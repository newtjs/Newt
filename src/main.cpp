#include <unistd.h>
#include <sys/wait.h>
#include <sys/stat.h>
#include <limits.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <errno.h>
#include <signal.h>
#include <spawn.h>
#include <pwd.h>
#include <iostream>
#include <fstream>
#include <sstream>
#include <filesystem>
#include <regex>
#include <stdexcept>
#include <thread>
#include <chrono>
#include <vector>

#include "cli.hpp"
#include "ipc.hpp"

namespace fs = std::filesystem;

extern char** environ;

static std::string RandomHex(size_t byteCount) {
    std::string result;
    unsigned char bytes[32] = {};
    std::ifstream random("/dev/urandom", std::ios::binary);
    if (random.is_open() && byteCount <= sizeof(bytes)) {
        random.read(reinterpret_cast<char*>(bytes), byteCount);
    }
    static const char* hex = "0123456789abcdef";
    for (size_t i = 0; i < byteCount; ++i) {
        result += hex[(bytes[i] >> 4) & 0xF];
        result += hex[bytes[i] & 0xF];
    }
    return result;
}

static std::string FindExecutable(const std::string& name) {
    const char* pathEnv = std::getenv("PATH");
    std::stringstream paths(pathEnv ? pathEnv : "");
    std::string directory;
    while (std::getline(paths, directory, ':')) {
        if (directory.empty()) continue;
        const fs::path candidate = fs::path(directory) / name;
        if (fs::exists(candidate) && access(candidate.c_str(), X_OK) == 0) {
            return candidate.string();
        }
    }
    return name;
}

struct AppConfig {
    std::string name = "Newt.js";
    std::string version = "0.1.0";
    int width = 1024;
    int height = 768;
    bool frame = true;
    std::string entry = "index.html";
    std::string icon = "";
};

static AppConfig ParseNewtJson(const fs::path& jsonPath) {
    AppConfig cfg;
    std::ifstream file(jsonPath);
    if (!file.is_open()) return cfg;
    std::stringstream buffer;
    buffer << file.rdbuf();
    std::string content = buffer.str();
    std::smatch match;
    if (std::regex_search(content, match, std::regex(R"raw("name"\s*:\s*"([^"]+)")raw"))) cfg.name = match[1].str();
    if (std::regex_search(content, match, std::regex(R"raw("entry"\s*:\s*"([^"]+)")raw"))) cfg.entry = match[1].str();
    if (std::regex_search(content, match, std::regex(R"raw("width"\s*:\s*(\d+))raw"))) cfg.width = std::stoi(match[1].str());
    if (std::regex_search(content, match, std::regex(R"raw("height"\s*:\s*(\d+))raw"))) cfg.height = std::stoi(match[1].str());
    if (std::regex_search(content, match, std::regex(R"raw("frame"\s*:\s*(true|false))raw"))) cfg.frame = (match[1].str() == "true");
    if (std::regex_search(content, match, std::regex(R"raw("icon"\s*:\s*"([^"]+)")raw"))) cfg.icon = match[1].str();
    return cfg;
}

static AppConfig LoadConfig(const fs::path& projectRoot) {
    AppConfig cfg;
    const fs::path legacyMuonic = projectRoot / "muonic.json";
    if (fs::exists(legacyMuonic)) cfg = ParseNewtJson(legacyMuonic);
    const fs::path legacyNewt = projectRoot / "newt.json";
    if (fs::exists(legacyNewt)) cfg = ParseNewtJson(legacyNewt);

    const newt_cli::PackageInfo package =
        newt_cli::ReadPackageJson(projectRoot / "package.json");

    if (!package.name.empty()) cfg.name = package.name;
    if (!package.version.empty()) cfg.version = package.version;

    if (!package.newt.empty()) {
        const std::string title = newt_cli::JsonString(package.newt, "title");
        if (!title.empty()) cfg.name = title;

        const std::string entry = newt_cli::JsonString(package.newt, "entry");
        if (!entry.empty()) cfg.entry = entry;

        const std::string icon = newt_cli::JsonString(package.newt, "icon");
        if (!icon.empty()) cfg.icon = icon;

        const int width = newt_cli::JsonInt(package.newt, "width");
        if (width > 0) cfg.width = width;
        const int height = newt_cli::JsonInt(package.newt, "height");
        if (height > 0) cfg.height = height;
        cfg.frame = newt_cli::JsonBool(package.newt, "frame", cfg.frame);
    }
    return cfg;
}

static std::string FindNodeEntry(const fs::path& projectRoot) {
    if (projectRoot.empty()) return "";
    const fs::path direct = projectRoot / "main.js";
    if (fs::exists(direct)) return fs::weakly_canonical(direct).string();

    const fs::path packageJson = projectRoot / "package.json";
    if (!fs::exists(packageJson)) return "";
    std::ifstream file(packageJson);
    std::stringstream buffer;
    buffer << file.rdbuf();
    const std::string content = buffer.str();
    std::smatch match;
    if (!std::regex_search(content, match,
                           std::regex(R"raw("main"\s*:\s*"([^"]+)")raw"))) {
        return "";
    }
    const fs::path candidate = projectRoot / match[1].str();
    if (!fs::exists(candidate)) return "";
    return fs::weakly_canonical(candidate).string();
}


static void PrepareProfile(const fs::path& profileDir, const fs::path& shellAppDir,
                           bool frameless) {
    std::error_code ec;
    fs::create_directories(profileDir, ec);

    const fs::path lockPath = profileDir / "lock";
    if (fs::is_symlink(lockPath, ec)) {
        const std::string target = fs::read_symlink(lockPath, ec).string();
        const size_t sep = target.rfind(":+");
        bool stale = true;
        if (sep != std::string::npos) {
            const pid_t owner = static_cast<pid_t>(strtol(target.c_str() + sep + 2, nullptr, 10));
            if (owner > 0 && kill(owner, 0) == 0) stale = false;
        }
        if (stale) fs::remove(lockPath, ec);
    }

    const fs::path prefsPath = shellAppDir / "defaults" / "preferences" / "prefs.js";
    std::ifstream defaults(prefsPath);
    std::ofstream userJs(profileDir / "user.js", std::ios::trunc);
    if (!userJs.is_open()) return;

    if (!defaults.is_open()) return;

    static const std::regex prefRe(R"raw(^\s*pref\(\s*"([^"]+)"\s*,\s*(.*?)\s*\);\s*$)raw");
    std::string line;
    std::smatch match;
    while (std::getline(defaults, line)) {
        if (std::regex_match(line, match, prefRe)) {
            if (frameless && match[1].str() == "toolkit.defaultChromeURI") continue;
            userJs << "user_pref(\"" << match[1].str() << "\", " << match[2].str() << ");\n";
        }
    }

    
    if (frameless) {
        userJs << "user_pref(\"toolkit.defaultChromeURI\", "
                  "\"chrome://newt/content/bootstrap.xhtml\");\n";
    }
}

static fs::path ResolveIcon(const std::string& icon,
                            const fs::path& appDir,
                            const fs::path& shellAppDir) {
    if (!icon.empty() && !appDir.empty()) {
        const fs::path candidate = fs::path(appDir) / icon;
        if (fs::exists(candidate)) return fs::weakly_canonical(candidate);
    }
    const fs::path defaultIcon = newt_cli::FindDefaultIcon(shellAppDir);
    return defaultIcon.empty()
        ? fs::weakly_canonical(shellAppDir / "chrome" / "icons" / "default" /
                               "newt-window.png")
        : fs::weakly_canonical(defaultIcon);
}

static void WriteDesktopFile(const fs::path& iconPath, const std::string& executable) {
#ifdef __linux__
    const char* home = getenv("HOME");
    if (!home || !*home) {
        if (const passwd* pw = getpwuid(getuid())) home = pw->pw_dir;
    }
    if (!home || !*home) return;

    std::error_code ec;
    const fs::path appsDir = fs::path(home) / ".local" / "share" / "applications";
    fs::create_directories(appsDir, ec);
    if (ec) return;

    std::ofstream desktop(appsDir / "newtjs.desktop", std::ios::trunc);
    if (!desktop.is_open()) return;

    desktop << "[Desktop Entry]\n"
            << "Type=Application\n"
            << "Name=Newt.js\n"
            << "Exec=" << executable << " %u\n"
            << "Icon=" << iconPath.string() << "\n"
            << "NoDisplay=true\n"
            << "StartupWMClass=newtjs\n"
            << "Terminal=false\n";
#endif
}

int main(int argc, char* argv[]) {
    char exePath[PATH_MAX];
    ssize_t len = readlink("/proc/self/exe", exePath, sizeof(exePath) - 1);
    if (len == -1) { perror("readlink"); return 1; }
    exePath[len] = '\0';
    char* lastSlash = strrchr(exePath, '/');
    if (lastSlash) *lastSlash = '\0';

    const fs::path repoRoot = fs::weakly_canonical(fs::path(exePath) / "..");
    fs::path shellAppDir = repoRoot / "app";

    if (newt_cli::HandleInit(argc, argv, shellAppDir)) return 0;
    if (newt_cli::HandleBuild(argc, argv, fs::path(exePath) / "newt", repoRoot)) return 0;

    AppConfig cfg;
    std::string appDir = "";
    std::string entryFile = "";
    fs::path projectRoot;

    fs::path requestedPath;
    if (argc > 1) {
        requestedPath = fs::path(argv[1]);
    } else {
        

        const fs::path packaged = fs::path(exePath) / "resources" / "app";
        if (fs::exists(packaged)) requestedPath = packaged;
    }

    if (!requestedPath.empty()) {
        fs::path projectPath = requestedPath;
        if (!fs::exists(projectPath)) {
            std::cerr << "Error: Path " << projectPath << " does not exist." << std::endl;
            return 1;
        }
        if (fs::is_directory(projectPath)) {
            projectRoot = fs::weakly_canonical(projectPath);
            cfg = LoadConfig(projectRoot);
            appDir = projectRoot.string();
            entryFile = cfg.entry;
        } else {
            const fs::path canonicalFile = fs::weakly_canonical(projectPath);
            projectRoot = canonicalFile.parent_path();
            appDir = projectRoot.string();
            entryFile = canonicalFile.filename().string();
        }
    }

    const std::string nodeEntry = FindNodeEntry(projectRoot);
    const bool nodeMode = !nodeEntry.empty();

    
    if (!nodeMode && !appDir.empty() &&
        !fs::exists(fs::path(appDir) / cfg.entry)) {
        std::cerr << "Error: Entry file '" << cfg.entry << "' not found." << std::endl;
        return 1;
    }

    setenv("NEWT_APP_DIR", appDir.c_str(), 1);
    setenv("NEWT_ENTRY_FILE", entryFile.c_str(), 1);
    setenv("NEWT_WIN_TITLE", cfg.name.c_str(), 1);
    setenv("NEWT_APP_VERSION", cfg.version.c_str(), 1);
    setenv("NEWT_WIN_WIDTH", std::to_string(cfg.width).c_str(), 1);
    setenv("NEWT_WIN_HEIGHT", std::to_string(cfg.height).c_str(), 1);
    setenv("NEWT_WIN_FRAME", cfg.frame ? "true" : "false", 1);
    unsetenv("NEWT_PRELOAD");
    unsetenv("NEWT_LOAD_URL");

    const std::string fullBinPath = std::string(exePath) + "/newt";
    setenv("NEWT_BIN_PATH", fullBinPath.c_str(), 1);

    char geckoDir[PATH_MAX], geckoBin[PATH_MAX], appIni[PATH_MAX];
    const char* geckoCandidates[] = {
        "%s/vendor/newt-runtime/bin",
        "%s/../vendor/newt-runtime/bin",
        "%s/../runtime/vendor/newt-runtime/bin",
        "%s/vendor/gecko/bin",
        "%s/../vendor/gecko/bin",
        "%s/../runtime/vendor/gecko/bin"
    };
    geckoBin[0] = '\0';
    for (const char* candidate : geckoCandidates) {
        snprintf(geckoDir, sizeof(geckoDir), candidate, exePath);
        snprintf(geckoBin, sizeof(geckoBin), "%s/firefox", geckoDir);
        if (access(geckoBin, X_OK) == 0) break;
    }
    if (access(geckoBin, X_OK) == 0) {
        const fs::path localIni = fs::path(exePath) / "app" / "application.ini";
        if (fs::exists(localIni)) {
            snprintf(appIni, sizeof(appIni), "%s", localIni.c_str());
        } else {
            snprintf(appIni, sizeof(appIni), "%s/../app/application.ini", exePath);
        }
    } else {
        snprintf(geckoDir, sizeof(geckoDir), "./vendor/gecko/bin");
        snprintf(geckoBin, sizeof(geckoBin), "%s/firefox", geckoDir);
        snprintf(appIni, sizeof(appIni), "./app/application.ini");
    }
    shellAppDir = fs::path(appIni).parent_path();

    const pid_t mainPid = getpid();
    const std::string ipcToken = RandomHex(16);
    IpcServer ipc;
    ipc.setAuthToken(ipcToken);
    setenv("NEWT_IPC_TOKEN", ipcToken.c_str(), 1);
    if (nodeMode) ipc.enableWorker();

    ipc.setHandler("ping", [](const std::string&) {
        return std::string("pong from Newt C++ Main Process");
    });

    ipc.setHandler("sys:info", [mainPid](const std::string&) {
        char host[256] = "unknown";
        if (::gethostname(host, sizeof(host)) != 0) {
            std::strncpy(host, "unknown", sizeof(host));
        }
        host[sizeof(host) - 1] = '\0';
        return std::string("{\"os\":\"linux\",\"arch\":\"x86_64\",\"hostname\":\"") +
               IpcServer::escape(host) + "\",\"mainPid\":" +
               std::to_string(mainPid) + "}";
    });

    ipc.setHandler("app:version", [](const std::string&) {
        return std::string("0.1.0");
    });

    ipc.setHandler("newt:window", [&ipc](const std::string& data) {
        const auto fields = IpcServer::decodeObject(data);
        IpcServer::WindowConfig config;
        auto get = [&fields](const std::string& key, const std::string& fallback) {
            const auto it = fields.find(key);
            return it == fields.end() ? fallback : it->second;
        };
        config.title = get("title", "Newt.js");
        config.entry = get("entry", "index.html");
        config.url = get("url", "");
        config.preload = get("preload", "");
        config.icon = get("icon", "");
        config.width = std::atoi(get("width", "1024").c_str());
        config.height = std::atoi(get("height", "768").c_str());
        config.frame = get("frame", "true") != "false";
        if (config.width < 100) config.width = 100;
        if (config.height < 100) config.height = 100;
        ipc.setWindowConfig(config);
        return std::string("ok");
    });

    ipc.setHandler("newt:expose", [&ipc](const std::string& data) {
        ipc.setExposedApi(data);
        return std::string("ok");
    });

    ipc.setHandler("newt:preloadState", [&ipc](const std::string&) {
        return ipc.exposedApi();
    });

    ipc.setHandler("newt:windowAction", [&ipc](const std::string& data) {
        ipc.queueWindowAction(data);
        return std::string("ok");
    });

    ipc.setHandler("newt:takeWindowAction", [&ipc](const std::string&) {
        return ipc.takeWindowAction();
    });

    ipc.setHandler("newt:quit", [&ipc](const std::string&) {
        ipc.requestQuit();
        return std::string("ok");
    });

    ipc.setHandler("newt:sendToRenderer", [&ipc](const std::string& data) {
        ipc.sendToWorker("newt:rendererEvent", data);
        return std::string("ok");
    });

    ipc.setHandler("newt:rendererReady", [&ipc](const std::string&) {
        ipc.sendToWorker("newt:appEvent", "ready-to-show");
        return std::string("ok");
    });

    auto runZenity = [](const char* command) {
        FILE* pipe = popen(command, "r");
        if (!pipe) throw std::runtime_error("Could not start zenity");
        char buffer[4096];
        std::string result;
        while (std::fgets(buffer, sizeof(buffer), pipe)) result += buffer;
        const int status = pclose(pipe);
        while (!result.empty() &&
               (result.back() == '\n' || result.back() == '\r')) {
            result.pop_back();
        }
        if (result.empty() && status != 0) return std::string("");
        return result;
    };

    ipc.setHandler("shell:openExternal", [](const std::string& url) {
        if (url.empty()) throw std::runtime_error("Empty URL");
        const std::string opener = FindExecutable("xdg-open");
        char* args[] = { const_cast<char*>("xdg-open"),
                         const_cast<char*>(url.c_str()), nullptr };
        pid_t child = -1;
        if (posix_spawn(&child, opener.c_str(), nullptr, nullptr, args, environ) != 0) {
            throw std::runtime_error("posix_spawn failed for xdg-open");
        }
        int status = 0;
        waitpid(child, &status, 0);
        if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
            throw std::runtime_error("xdg-open returned an error");
        }
        return std::string("opened: ") + url;
    });

    ipc.setHandler("shell:openPath", [](const std::string& targetPath) {
        if (targetPath.empty()) throw std::runtime_error("Empty path");
        const std::string opener = FindExecutable("xdg-open");
        char* args[] = { const_cast<char*>("xdg-open"),
                         const_cast<char*>(targetPath.c_str()), nullptr };
        pid_t child = -1;
        if (posix_spawn(&child, opener.c_str(), nullptr, nullptr, args, environ) != 0) {
            throw std::runtime_error("posix_spawn failed for xdg-open");
        }
        int status = 0;
        waitpid(child, &status, 0);
        if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
            throw std::runtime_error("xdg-open returned an error");
        }
        return std::string("opened: ") + targetPath;
    });

    ipc.setHandler("dialog:openFile", [runZenity](const std::string&) {
        return runZenity("zenity --file-selection 2>/dev/null");
    });

    ipc.setHandler("dialog:saveFile", [runZenity](const std::string&) {
        return runZenity("zenity --file-selection --save 2>/dev/null");
    });

    ipc.setHandler("fs:readText", [](const std::string& path) {
        if (path.empty()) throw std::runtime_error("Empty path");
        std::ifstream file(path, std::ios::binary);
        if (!file.is_open()) throw std::runtime_error("Could not read: " + path);
        std::stringstream contents;
        contents << file.rdbuf();
        return contents.str();
    });

    ipc.setHandler("fs:writeText", [](const std::string& data) {
        const auto args = IpcServer::decodeStringArray(data);
        if (args.size() != 2) {
            throw std::runtime_error("fs:writeText expects [path, content]");
        }
        std::ofstream file(args[0], std::ios::binary | std::ios::trunc);
        if (!file.is_open()) {
            throw std::runtime_error("Could not write: " + args[0]);
        }
        file << args[1];
        if (!file) throw std::runtime_error("Error writing: " + args[0]);
        return std::string("ok");
    });

    ipc.start();
    setenv("NEWT_IPC_SOCKET", ipc.path().c_str(), 1);
    if (nodeMode) {
        setenv("NEWT_IPC_WORKER_SOCKET", ipc.workerPath().c_str(), 1);
        setenv("NEWT_NODE_MODE", "1", 1);
    } else {
        unsetenv("NEWT_NODE_MODE");
    }

    std::cout << "[NewtJS] Main Process started." << std::endl;
    std::cout << "[NewtJS] Mode: " << (nodeMode ? "Node.js" : "static") << std::endl;

    pid_t nodePid = -1;
    if (nodeMode) {
        const fs::path localPackages = fs::path(exePath) / "packages";
        const fs::path parentPackages = fs::path(exePath) / ".." / "packages";
        const fs::path runtimePackages = fs::path(exePath) / ".." / "runtime" /
                                         "packages";
        const fs::path packagesDir = fs::weakly_canonical(
            fs::exists(localPackages) ? localPackages
            : (fs::exists(parentPackages) ? parentPackages : runtimePackages));
        std::string nodePath = packagesDir.string();
        if (const char* existing = getenv("NODE_PATH")) {
            nodePath += ":" + std::string(existing);
        }
        setenv("NODE_PATH", nodePath.c_str(), 1);

        std::string nodeBinary;
        for (const fs::path& candidate : {
                 fs::path(exePath) / "vendor" / "newt-runtime" / "bin" / "node",
                 fs::path(exePath) / ".." / "vendor" / "newt-runtime" / "bin" / "node",
                 fs::path(exePath) / ".." / "runtime" / "vendor" / "newt-runtime" /
                     "bin" / "node"}) {
            if (fs::exists(candidate) && access(candidate.c_str(), X_OK) == 0) {
                nodeBinary = candidate.string();
                break;
            }
        }
        if (nodeBinary.empty()) nodeBinary = FindExecutable("node");
        std::cout << "[NewtJS] Node binary: " << nodeBinary << std::endl;

        char* nodeArgs[] = { const_cast<char*>("node"),
                             const_cast<char*>(nodeEntry.c_str()), nullptr };
        if (posix_spawn(&nodePid, nodeBinary.c_str(), nullptr, nullptr,
                        nodeArgs, environ) != 0) {
            perror("posix_spawn(node)");
            ipc.stop();
            return 1;
        }

        

        for (int i = 0; i < 400 && !ipc.hasWindowConfig() && !ipc.quitRequested(); ++i) {
            int nodeStatus = 0;
            if (waitpid(nodePid, &nodeStatus, WNOHANG) == nodePid) {
                std::cerr << "[NewtJS] Node exited before creating the window ("
                          << nodeStatus << ")." << std::endl;
                nodePid = -1;
                break;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }

        if (!ipc.hasWindowConfig()) {
            if (nodePid > 0) {
                kill(nodePid, SIGTERM);
                waitpid(nodePid, nullptr, 0);
            }
            ipc.stop();
            std::cerr << "[NewtJS] BrowserWindow did not send a configuration."
                      << std::endl;
            return 1;
        }

        const IpcServer::WindowConfig window = ipc.windowConfig();
        cfg.name = window.title;
        cfg.width = window.width;
        cfg.height = window.height;
        cfg.frame = window.frame;
        cfg.icon = window.icon;
        entryFile = window.entry.empty() ? "index.html" : window.entry;

        setenv("NEWT_APP_DIR", appDir.c_str(), 1);
        setenv("NEWT_ENTRY_FILE", entryFile.c_str(), 1);
        setenv("NEWT_WIN_TITLE", cfg.name.c_str(), 1);
        setenv("NEWT_WIN_WIDTH", std::to_string(cfg.width).c_str(), 1);
        setenv("NEWT_WIN_HEIGHT", std::to_string(cfg.height).c_str(), 1);
        setenv("NEWT_WIN_FRAME", cfg.frame ? "true" : "false", 1);
        if (!window.preload.empty()) {
            setenv("NEWT_PRELOAD", window.preload.c_str(), 1);
        }
        if (!window.url.empty()) {
            setenv("NEWT_LOAD_URL", window.url.c_str(), 1);
        }
        std::cout << "[NewtJS] Window: " << cfg.name << " "
                  << cfg.width << "x" << cfg.height << std::endl;
    }

    const char* home = std::getenv("HOME");
    if (!home || !*home) {
        if (const passwd* pw = getpwuid(getuid())) home = pw->pw_dir;
    }
    const std::string homeDir = home ? home : "/tmp";
    const newt_cli::PackageInfo packageInfo =
        newt_cli::ReadPackageJson(projectRoot / "package.json");
    std::string profileSlug = "default";
    if (!packageInfo.name.empty()) {
        profileSlug = newt_cli::Sanitize(packageInfo.name);
    } else if (!appDir.empty()) {
        profileSlug = newt_cli::Sanitize(cfg.name);
    }
    const fs::path profileDir = fs::path(homeDir) / ".config" / "newt" /
                                "profiles" / profileSlug;
    const std::string profile = profileDir.string();

    const fs::path iconPath = ResolveIcon(cfg.icon, appDir, shellAppDir);
    setenv("NEWT_WIN_ICON", iconPath.string().c_str(), 1);
    WriteDesktopFile(iconPath, fullBinPath);
    PrepareProfile(profile, shellAppDir, !cfg.frame);

    std::cout << "[NewtJS] Icon: " << iconPath.string() << std::endl;
    if (!appDir.empty()) {
        std::cout << "[NewtJS] Loading: " << appDir << "/" << entryFile << std::endl;
    } else {
        std::cout << "[NewtJS] Loading welcome screen..." << std::endl;
    }

    setenv("LD_LIBRARY_PATH", geckoDir, 1);
    std::vector<std::string> geckoArgs = {
        geckoBin, "-app", appIni, "-profile", profile, "-no-remote"
    };
    if (getenv("NEWT_DEBUG")) geckoArgs.push_back("-jsconsole");
    std::vector<char*> geckoArgv;
    for (std::string& arg : geckoArgs) geckoArgv.push_back(const_cast<char*>(arg.c_str()));
    geckoArgv.push_back(nullptr);

    pid_t geckoPid = -1;
    if (posix_spawn(&geckoPid, geckoBin, nullptr, nullptr,
                    geckoArgv.data(), environ) != 0) {
        perror("posix_spawn(gecko)");
        if (nodePid > 0) { kill(nodePid, SIGTERM); waitpid(nodePid, nullptr, 0); }
        ipc.stop();
        return 1;
    }

    int geckoStatus = 0;
    waitpid(geckoPid, &geckoStatus, 0);
    ipc.sendToWorker("newt:appEvent", "closed");
    ipc.sendToWorker("newt:appEvent", "window-all-closed");

    if (nodePid > 0) {
        kill(nodePid, SIGTERM);
        waitpid(nodePid, nullptr, 0);
    }
    ipc.stop();
    return WIFEXITED(geckoStatus) ? WEXITSTATUS(geckoStatus) : 1;
}
