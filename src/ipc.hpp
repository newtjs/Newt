#pragma once








#include <poll.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/un.h>
#include <unistd.h>

#include <atomic>
#include <cctype>
#include <cstdlib>
#include <fstream>
#include <cerrno>
#include <cstddef>
#include <cstring>
#include <functional>
#include <map>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

class IpcServer {
public:
    using Handler = std::function<std::string(const std::string&)>;

    struct WindowConfig {
        std::string title = "Newt.js";
        std::string entry = "index.html";
        std::string url;
        std::string preload;
        std::string icon;
        int width = 1024;
        int height = 768;
        bool frame = true;
        bool ready = false;
    };

    explicit IpcServer(std::string path = "")
        : path_(path.empty() ? MakeSocketPath() : std::move(path)) {}

    ~IpcServer() { stop(); }

    IpcServer(const IpcServer&) = delete;
    IpcServer& operator=(const IpcServer&) = delete;

    static constexpr size_t kMaxMessage = 16 * 1024 * 1024;

    const std::string& path() const { return path_; }
    std::string workerPath() const { return path_ + ".node"; }

    void setAuthToken(std::string token) { authToken_ = std::move(token); }

    void setHandler(const std::string& channel, Handler handler) {
        std::lock_guard<std::mutex> lock(handlersMutex_);
        handlers_[channel] = std::move(handler);
    }

    
    void enableWorker() { workerEnabled_ = true; }

    void start() {
        if (running_.exchange(true)) return;
        thread_ = std::thread([this]() { run(); });
        if (workerEnabled_) {
            workerThread_ = std::thread([this]() { runWorker(); });
        }
    }

    void stop() {
        if (!running_.exchange(false)) return;
        if (thread_.joinable()) thread_.join();
        if (workerThread_.joinable()) workerThread_.join();
        {
            std::lock_guard<std::mutex> lock(clientsMutex_);
            for (auto& client : clients_) {
                if (client.joinable()) client.join();
            }
            clients_.clear();
        }
        if (serverFd_ >= 0) { ::close(serverFd_); serverFd_ = -1; }
        if (workerFd_ >= 0) { ::close(workerFd_); workerFd_ = -1; }
        workerClientFd_ = -1;
        ::unlink(path_.c_str());
        ::unlink(workerPath().c_str());
    }

    
    static std::vector<std::string> decodeStringArray(const std::string& s) {
        std::vector<std::string> out;
        size_t i = 0;
        skipWhitespace(s, i);
        if (i >= s.size() || s[i] != '[') return out;
        ++i;
        while (i < s.size()) {
            skipWhitespace(s, i);
            if (s[i] == ']') return out;
            std::string value;
            if (!parseString(s, i, value)) return {};
            out.push_back(value);
            skipWhitespace(s, i);
            if (i < s.size() && s[i] == ',') { ++i; continue; }
            if (i < s.size() && s[i] == ']') return out;
            return {};
        }
        return {};
    }

    
    static std::map<std::string, std::string> decodeObject(const std::string& s) {
        std::map<std::string, std::string> out;
        size_t i = 0;
        skipWhitespace(s, i);
        if (i >= s.size() || s[i] != '{') return out;
        ++i;
        while (i < s.size()) {
            skipWhitespace(s, i);
            if (s[i] == '}') break;
            std::string key;
            if (!parseString(s, i, key)) return out;
            skipWhitespace(s, i);
            if (i >= s.size() || s[i] != ':') return out;
            ++i;
            skipWhitespace(s, i);

            if (i < s.size() && s[i] == '"') {
                std::string value;
                if (!parseString(s, i, value)) return out;
                out[key] = value;
            } else if (i < s.size() && (std::isdigit(static_cast<unsigned char>(s[i])) ||
                                        s[i] == '-' || s[i] == '+')) {
                long number = 0;
                if (!parseNumber(s, i, number)) return out;
                out[key] = std::to_string(number);
            } else {
                const size_t start = i;
                while (i < s.size() && s[i] != ',' && s[i] != '}') ++i;
                out[key] = s.substr(start, i - start);
            }

            skipWhitespace(s, i);
            if (i < s.size() && s[i] == ',') { ++i; continue; }
            if (i < s.size() && s[i] == '}') break;
            return out;
        }
        return out;
    }

    static std::string escape(const std::string& value) {
        std::string out;
        out.reserve(value.size() + 8);
        static const char* hex = "0123456789abcdef";
        size_t i = 0;
        while (i < value.size()) {
            unsigned char c = static_cast<unsigned char>(value[i]);
            switch (c) {
                case '"': out += "\\\""; ++i; break;
                case '\\': out += "\\\\"; ++i; break;
                case '\n': out += "\\n"; ++i; break;
                case '\r': out += "\\r"; ++i; break;
                case '\t': out += "\\t"; ++i; break;
                case '\b': out += "\\b"; ++i; break;
                case '\f': out += "\\f"; ++i; break;
                default:
                    if (c < 0x20) {
                        out += "\\u00";
                        out += hex[(c >> 4) & 0xF];
                        out += hex[c & 0xF];
                        ++i;
                    } else if (c < 0x80) {
                        out += static_cast<char>(c);
                        ++i;
                    } else {
                        unsigned int codepoint = 0;
                        int seq_len = 0;
                        bool invalid = false;

                        if ((c & 0xE0) == 0xC0) {
                            if (i + 1 >= value.size()) {
                                invalid = true;
                            } else {
                                unsigned char c2 = static_cast<unsigned char>(value[i + 1]);
                                if ((c2 & 0xC0) != 0x80) {
                                    invalid = true;
                                } else if (c < 0xC2) {
                                    invalid = true;
                                } else {
                                    codepoint = (static_cast<unsigned int>(c & 0x1F) << 6) | (c2 & 0x3F);
                                    seq_len = 2;
                                }
                            }
                        } else if ((c & 0xF0) == 0xE0) {
                            if (i + 2 >= value.size()) {
                                invalid = true;
                            } else {
                                unsigned char c2 = static_cast<unsigned char>(value[i + 1]);
                                unsigned char c3 = static_cast<unsigned char>(value[i + 2]);
                                if ((c2 & 0xC0) != 0x80 || (c3 & 0xC0) != 0x80) {
                                    invalid = true;
                                } else if (c == 0xE0 && (c2 & 0xE0) == 0x80) {
                                    invalid = true;
                                } else if (c == 0xED && (c2 & 0xE0) == 0xA0) {
                                    invalid = true;
                                } else {
                                    codepoint = (static_cast<unsigned int>(c & 0x0F) << 12) |
                                               (static_cast<unsigned int>(c2 & 0x3F) << 6) |
                                               (c3 & 0x3F);
                                    seq_len = 3;
                                }
                            }
                        } else if ((c & 0xF8) == 0xF0) {
                            if (i + 3 >= value.size()) {
                                invalid = true;
                            } else {
                                unsigned char c2 = static_cast<unsigned char>(value[i + 1]);
                                unsigned char c3 = static_cast<unsigned char>(value[i + 2]);
                                unsigned char c4 = static_cast<unsigned char>(value[i + 3]);
                                if ((c2 & 0xC0) != 0x80 || (c3 & 0xC0) != 0x80 || (c4 & 0xC0) != 0x80) {
                                    invalid = true;
                                } else if (c > 0xF4) {
                                    invalid = true;
                                } else if (c == 0xF0 && (c2 & 0xF0) == 0x80) {
                                    invalid = true;
                                } else {
                                    codepoint = (static_cast<unsigned int>(c & 0x07) << 18) |
                                               (static_cast<unsigned int>(c2 & 0x3F) << 12) |
                                               (static_cast<unsigned int>(c3 & 0x3F) << 6) |
                                               (c4 & 0x3F);
                                    seq_len = 4;
                                }
                            }
                        } else {
                            invalid = true;
                        }

                        if (invalid) {
                            out += "\\ufffd";
                            ++i;
                        } else {
                            i += static_cast<size_t>(seq_len);
                            if (codepoint > 0xFFFF) {
                                unsigned int cp = codepoint - 0x10000;
                                unsigned short high = 0xD800 + (cp >> 10);
                                unsigned short low = 0xDC00 + (cp & 0x3FF);
                                out += "\\u";
                                out += hex[(high >> 12) & 0xF];
                                out += hex[(high >> 8) & 0xF];
                                out += hex[(high >> 4) & 0xF];
                                out += hex[high & 0xF];
                                out += "\\u";
                                out += hex[(low >> 12) & 0xF];
                                out += hex[(low >> 8) & 0xF];
                                out += hex[(low >> 4) & 0xF];
                                out += hex[low & 0xF];
                            } else {
                                out += "\\u";
                                out += hex[(codepoint >> 12) & 0xF];
                                out += hex[(codepoint >> 8) & 0xF];
                                out += hex[(codepoint >> 4) & 0xF];
                                out += hex[codepoint & 0xF];
                            }
                        }
                    }
            }
        }
        return out;
    }

    bool hasWindowConfig() const {
        std::lock_guard<std::mutex> lock(stateMutex_);
        return windowConfig_.ready;
    }

    WindowConfig windowConfig() const {
        std::lock_guard<std::mutex> lock(stateMutex_);
        return windowConfig_;
    }

    void setWindowConfig(WindowConfig config) {
        config.ready = true;
        std::lock_guard<std::mutex> lock(stateMutex_);
        windowConfig_ = std::move(config);
    }

    void setExposedApi(std::string json) {
        std::lock_guard<std::mutex> lock(stateMutex_);
        exposedApi_ = std::move(json);
    }

    std::string exposedApi() const {
        std::lock_guard<std::mutex> lock(stateMutex_);
        return exposedApi_;
    }

    void queueWindowAction(std::string action) {
        std::lock_guard<std::mutex> lock(stateMutex_);
        windowActions_.push_back(std::move(action));
    }

    std::string takeWindowAction() {
        std::lock_guard<std::mutex> lock(stateMutex_);
        if (windowActions_.empty()) return "";
        const std::string action = windowActions_.front();
        windowActions_.erase(windowActions_.begin());
        return action;
    }

    bool quitRequested() const {
        std::lock_guard<std::mutex> lock(stateMutex_);
        return quitRequested_;
    }

    void requestQuit() {
        std::lock_guard<std::mutex> lock(stateMutex_);
        quitRequested_ = true;
    }

    void sendToWorker(const std::string& channel, const std::string& data) {
        const int worker = workerClientFd_.load();
        if (worker < 0) return;
        std::string line = "{\"id\":0,\"channel\":\"";
        line += escape(channel);
        line += "\",\"data\":\"";
        line += escape(data);
        line += "\"}\n";
        sendAll(worker, line);
    }

private:
    static std::string MakeSocketPath() {
        const char* runtimeDir = std::getenv("XDG_RUNTIME_DIR");
        std::string dir = (runtimeDir && *runtimeDir) ? runtimeDir : "/tmp";
        unsigned char bytes[12] = {};
        std::ifstream random("/dev/urandom", std::ios::binary);
        if (random.is_open()) random.read(reinterpret_cast<char*>(bytes), sizeof(bytes));
        std::string suffix;
        static const char* hex = "0123456789abcdef";
        for (unsigned char byte : bytes) {
            suffix += hex[(byte >> 4) & 0xF];
            suffix += hex[byte & 0xF];
        }
        return dir + "/newt-ipc-" + suffix + ".sock";
    }

    static bool ParseAuth(const std::string& line, std::string& token) {
        const size_t key = line.find("\"auth\"");
        if (key == std::string::npos) return false;
        size_t colon = line.find(':', key + 6);
        if (colon == std::string::npos) return false;
        ++colon;
        skipWhitespace(line, colon);
        return parseString(line, colon, token);
    }

    bool checkAuth(int fd, const std::string& line) {
        std::string token;
        if (!ParseAuth(line, token) || token != authToken_) {
            sendAll(fd, makeResponse(0, false, "unauthorized"));
            return false;
        }
        return true;
    }

    static int listenOn(const std::string& path) {
        ::unlink(path.c_str());
        const int fd = ::socket(AF_UNIX, SOCK_STREAM, 0);
        if (fd < 0) return -1;

        struct sockaddr_un addr {};
        addr.sun_family = AF_UNIX;
        std::strncpy(addr.sun_path, path.c_str(), sizeof(addr.sun_path) - 1);
        const socklen_t len = static_cast<socklen_t>(
            offsetof(struct sockaddr_un, sun_path) + std::strlen(addr.sun_path) + 1);

        if (::bind(fd, reinterpret_cast<struct sockaddr*>(&addr), len) < 0 ||
            ::chmod(path.c_str(), 0600) < 0 ||
            ::listen(fd, 16) < 0) {
            ::close(fd);
            ::unlink(path.c_str());
            return -1;
        }
        return fd;
    }

    void run() {
        serverFd_ = listenOn(path_);
        if (serverFd_ < 0) { running_ = false; return; }

        while (running_.load()) {
            struct pollfd pfd { serverFd_, POLLIN, 0 };
            const int rc = ::poll(&pfd, 1, 100);
            if (rc <= 0) continue;
            const int client = ::accept(serverFd_, nullptr, nullptr);
            if (client >= 0) {
                std::lock_guard<std::mutex> lock(clientsMutex_);
                clients_.emplace_back([this, client]() {
                    handleClient(client);
                    ::close(client);
                });
            }
        }
    }

    void runWorker() {
        workerFd_ = listenOn(workerPath());
        if (workerFd_ < 0) return;

        while (running_.load()) {
            struct pollfd pfd { workerFd_, POLLIN, 0 };
            const int rc = ::poll(&pfd, 1, 100);
            if (rc <= 0) continue;
            const int client = ::accept(workerFd_, nullptr, nullptr);
            if (client >= 0) {
                workerClientFd_ = client;
                std::lock_guard<std::mutex> lock(clientsMutex_);
                clients_.emplace_back([this, client]() {
                    handleWorker(client);
                    ::close(client);
                });
            }
        }
    }

    void handleClient(int fd) {
        std::string buffer;
        bool authenticated = false;
        char chunk[4096];
        while (running_.load()) {
            struct pollfd pfd { fd, POLLIN, 0 };
            const int rc = ::poll(&pfd, 1, 100);
            if (rc == 0) continue;
            if (rc < 0) {
                if (errno == EINTR) continue;
                break;
            }

            const ssize_t n = ::recv(fd, chunk, sizeof(chunk), 0);
            if (n == 0 || (n < 0 && errno != EINTR)) break;
            if (n < 0) continue;
            buffer.append(chunk, static_cast<size_t>(n));

            if (buffer.size() > kMaxMessage) {
                sendAll(fd, makeResponse(0, false, "IPC message too large (max 16 MB)"));
                ::shutdown(fd, SHUT_WR);
                

                

                char drain[4096];
                while (running_.load() && ::recv(fd, drain, sizeof(drain), 0) > 0) {}
                return;
            }

            size_t newline;
            while ((newline = buffer.find('\n')) != std::string::npos) {
                const std::string line = buffer.substr(0, newline);
                buffer.erase(0, newline + 1);
                if (!line.empty()) {
                    if (!authenticated) {
                        if (!checkAuth(fd, line)) return;
                        authenticated = true;
                        continue;
                    }
                    const std::string response = process(fd, line);
                    if (!response.empty()) {
                        sendAll(fd, response);
                    }
                }
            }
        }
    }

    void handleWorker(int fd) {
        std::string buffer;
        bool authenticated = false;
        char chunk[4096];
        while (running_.load()) {
            struct pollfd pfd { fd, POLLIN, 0 };
            const int rc = ::poll(&pfd, 1, 100);
            if (rc == 0) continue;
            if (rc < 0) {
                if (errno == EINTR) continue;
                break;
            }
            const ssize_t n = ::recv(fd, chunk, sizeof(chunk), 0);
            if (n == 0 || (n < 0 && errno != EINTR)) break;
            if (n < 0) continue;
            buffer.append(chunk, static_cast<size_t>(n));

            if (buffer.size() > kMaxMessage) { buffer.clear(); return; }

            size_t newline;
            while ((newline = buffer.find('\n')) != std::string::npos) {
                const std::string line = buffer.substr(0, newline);
                buffer.erase(0, newline + 1);
                if (line.empty()) continue;

                if (!authenticated) {
                    if (!checkAuth(fd, line)) return;
                    authenticated = true;
                    continue;
                }

                long id = 0;
                std::string channel;
                std::string data;
                if (!parseRequest(line, id, channel, data)) continue;

                std::lock_guard<std::mutex> lock(pendingMutex_);
                const auto it = pendingWorker_.find(id);
                if (it == pendingWorker_.end()) continue;
                sendAll(it->second.clientFd,
                        withId(line, it->second.originalId) + "\n");
                pendingWorker_.erase(it);
            }
        }

        

        workerClientFd_ = -1;
        std::lock_guard<std::mutex> lock(pendingMutex_);
        for (const auto& entry : pendingWorker_) {
            sendAll(entry.second.clientFd,
                    makeResponse(entry.second.originalId, false,
                                 "Node worker disconnected"));
        }
        pendingWorker_.clear();
    }

    void sendAll(int fd, const std::string& payload) {
        size_t sent = 0;
        while (sent < payload.size()) {
            const ssize_t n = ::send(fd, payload.data() + sent,
                                     payload.size() - sent, MSG_NOSIGNAL);
            if (n <= 0) break;
            sent += static_cast<size_t>(n);
        }
    }

    
    std::string process(int clientFd, const std::string& line) {
        long id = 0;
        std::string channel;
        std::string data;
        if (!parseRequest(line, id, channel, data)) {
            return makeResponse(0, false, "invalid JSON request");
        }

        Handler handler;
        {
            std::lock_guard<std::mutex> lock(handlersMutex_);
            const auto it = handlers_.find(channel);
            if (it != handlers_.end()) handler = it->second;
        }

        if (handler) {
            try {
                return makeResponse(id, true, handler(data));
            } catch (const std::exception& e) {
                return makeResponse(id, false, e.what());
            } catch (...) {
                return makeResponse(id, false, "unknown handler error");
            }
        }

        const int worker = workerClientFd_.load();
        if (worker >= 0) {
            const long token = nextWorkerToken_++;
            {
                std::lock_guard<std::mutex> lock(pendingMutex_);
                pendingWorker_[token] = { clientFd, id };
            }
            sendAll(worker, withId(line, token) + "\n");
            return "";

        }

        return makeResponse(id, false, "unknown channel: " + channel);
    }

    
    static std::string withId(const std::string& json, long id) {
        const size_t key = json.find("\"id\":");
        if (key == std::string::npos) return json;
        size_t start = key + 5;
        skipWhitespace(json, start);
        if (start >= json.size()) return json;
        size_t end = start;
        if (json[end] == '-' || json[end] == '+') ++end;
        while (end < json.size() &&
               std::isdigit(static_cast<unsigned char>(json[end]))) ++end;
        if (end == start) return json;
        return json.substr(0, start) + std::to_string(id) + json.substr(end);
    }

    static std::string makeResponse(long id, bool ok, const std::string& value) {
        std::string out = "{\"id\":";
        out += std::to_string(id);
        out += ",\"ok\":";
        out += ok ? "true" : "false";
        out += ",\"";
        out += ok ? "result" : "error";
        out += "\":\"";
        const std::string escaped = escape(value);
        out += escaped;
        out += "\"}\n";
        return out;
    }

    static void skipWhitespace(const std::string& s, size_t& i) {
        while (i < s.size() && std::isspace(static_cast<unsigned char>(s[i]))) ++i;
    }

    static bool parseString(const std::string& s, size_t& i, std::string& out) {
        if (i >= s.size() || s[i] != '"') return false;
        ++i;
        out.clear();
        while (i < s.size()) {
            const char c = s[i++];
            if (c == '"') return true;
            if (c != '\\') { out += c; continue; }
            if (i >= s.size()) return false;
            const char e = s[i++];
            switch (e) {
                case '"': out += '"'; break;
                case '\\': out += '\\'; break;
                case '/': out += '/'; break;
                case 'n': out += '\n'; break;
                case 'r': out += '\r'; break;
                case 't': out += '\t'; break;
                case 'b': out += '\b'; break;
                case 'f': out += '\f'; break;
                case 'u': {
                    if (i + 4 > s.size()) return false;
                    out += "\\u";
                    out.append(s, i, 4);
                    i += 4;
                    break;
                }
                default: return false;
            }
        }
        return false;
    }

    static bool parseNumber(const std::string& s, size_t& i, long& out) {
        const size_t start = i;
        if (i < s.size() && (s[i] == '-' || s[i] == '+')) ++i;
        while (i < s.size() && std::isdigit(static_cast<unsigned char>(s[i]))) ++i;
        if (i == start) return false;
        try {
            out = std::stol(s.substr(start, i - start));
        } catch (...) {
            return false;
        }
        return true;
    }

    static void skipValue(const std::string& s, size_t& i) {
        skipWhitespace(s, i);
        if (i >= s.size()) return;
        if (s[i] == '"') {
            std::string ignored;
            parseString(s, i, ignored);
            return;
        }
        int depth = 0;
        while (i < s.size()) {
            const char c = s[i];
            if (c == '"') {
                std::string ignored;
                parseString(s, i, ignored);
                continue;
            }
            if (c == '{' || c == '[') ++depth;
            if (c == '}' || c == ']') {
                if (depth == 0) return;
                --depth;
                ++i;
                if (depth == 0) return;
                continue;
            }
            if (depth == 0 && (c == ',' || c == '}')) return;
            ++i;
        }
    }

    static bool parseRequest(const std::string& s, long& id,
                             std::string& channel, std::string& data) {
        size_t i = 0;
        skipWhitespace(s, i);
        if (i >= s.size() || s[i] != '{') return false;
        ++i;

        while (i < s.size()) {
            skipWhitespace(s, i);
            if (i < s.size() && s[i] == '}') return true;

            std::string key;
            if (!parseString(s, i, key)) return false;
            skipWhitespace(s, i);
            if (i >= s.size() || s[i] != ':') return false;
            ++i;
            skipWhitespace(s, i);

            if (key == "id") {
                if (!parseNumber(s, i, id)) return false;
            } else if (key == "channel") {
                if (!parseString(s, i, channel)) return false;
            } else if (key == "data") {
                if (!parseString(s, i, data)) return false;
            } else {
                skipValue(s, i);
            }

            skipWhitespace(s, i);
            if (i < s.size() && s[i] == ',') { ++i; continue; }
            if (i < s.size() && s[i] == '}') return true;
            return false;
        }
        return false;
    }

    std::string path_;
    std::atomic<bool> running_ { false };
    bool workerEnabled_ = false;
    std::thread thread_;
    std::thread workerThread_;
    int serverFd_ = -1;
    int workerFd_ = -1;
    std::atomic<int> workerClientFd_ { -1 };

    std::string authToken_;
    std::unordered_map<std::string, Handler> handlers_;
    std::mutex handlersMutex_;
    std::vector<std::thread> clients_;
    std::mutex clientsMutex_;

    struct PendingWorker {
        int clientFd;
        long originalId;
    };

    

    std::unordered_map<long, PendingWorker> pendingWorker_;
    std::mutex pendingMutex_;
    long nextWorkerToken_ = 1;

    mutable std::mutex stateMutex_;
    WindowConfig windowConfig_;
    std::string exposedApi_;
    std::vector<std::string> windowActions_;
    bool quitRequested_ = false;
};
