#include <unistd.h>
#include <sys/wait.h>
#include <sys/stat.h>
#include <limits.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <errno.h>
#include <signal.h>
#include <pwd.h>
#include <iostream>
#include <fstream>
#include <sstream>
#include <filesystem>
#include <regex>
#include <stdexcept>
#include <thread>
#include <chrono>

#include "cli.hpp"
#include "ipc.hpp"

namespace fs = std::filesystem;

struct AppConfig {
    std::string name = "Muonic.js";
    std::string version = "0.1.0";
    int width = 1024;
    int height = 768;
    bool frame = true;
    std::string entry = "index.html";
    std::string icon = "";
};

static AppConfig ParseMuonicJson(const fs::path& jsonPath) {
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

/* package.json manda; muonic.json suelto queda solo como fallback. */
static AppConfig LoadConfig(const fs::path& projectRoot) {
    AppConfig cfg;
    const fs::path legacy = projectRoot / "muonic.json";
    if (fs::exists(legacy)) cfg = ParseMuonicJson(legacy);

    const muonic_cli::PackageInfo package =
        muonic_cli::ReadPackageJson(projectRoot / "package.json");

    if (!package.name.empty()) cfg.name = package.name;
    if (!package.version.empty()) cfg.version = package.version;

    if (!package.muonic.empty()) {
        // Sin "title" (o vacío) se usa el "name" de la raíz del package.json.
        const std::string title = muonic_cli::JsonString(package.muonic, "title");
        if (!title.empty()) cfg.name = title;

        const std::string entry = muonic_cli::JsonString(package.muonic, "entry");
        if (!entry.empty()) cfg.entry = entry;

        const std::string icon = muonic_cli::JsonString(package.muonic, "icon");
        if (!icon.empty()) cfg.icon = icon;

        const int width = muonic_cli::JsonInt(package.muonic, "width");
        if (width > 0) cfg.width = width;
        const int height = muonic_cli::JsonInt(package.muonic, "height");
        if (height > 0) cfg.height = height;
        cfg.frame = muonic_cli::JsonBool(package.muonic, "frame", cfg.frame);
    }
    return cfg;
}

/* main.js en la raíz o campo "main" de package.json. */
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

/* El perfil se reutiliza para conservar localStorage, pero sus preferencias
 * se reescriben en cada arranque: un perfil cacheado podía mantener valores
 * de una ejecución anterior y romper la ventana. También se descarta el lock
 * de una instancia que ya no existe (típico tras un cierre forzado). */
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

    userJs << "// Generado por Muonic.js; no editar a mano.\n";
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

    /* La ventana inicial se crea antes de que corra cualquier script: para
     * quitar los bordes hay que abrir la ventana real desde bootstrap.xhtml
     * con titlebar=no en lugar de hacerlo directamente. */
    if (frameless) {
        userJs << "user_pref(\"toolkit.defaultChromeURI\", "
                  "\"chrome://muonic/content/bootstrap.xhtml\");\n";
    }
}

static fs::path ResolveIcon(const std::string& icon,
                            const fs::path& appDir,
                            const fs::path& shellAppDir) {
    if (!icon.empty() && !appDir.empty()) {
        const fs::path candidate = fs::path(appDir) / icon;
        if (fs::exists(candidate)) return fs::weakly_canonical(candidate);
    }
    const fs::path defaultIcon = muonic_cli::FindDefaultIcon(shellAppDir);
    return defaultIcon.empty()
        ? fs::weakly_canonical(shellAppDir / "chrome" / "icons" / "default" /
                               "muonic-window.png")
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

    std::ofstream desktop(appsDir / "muonicjs.desktop", std::ios::trunc);
    if (!desktop.is_open()) return;

    desktop << "[Desktop Entry]\n"
            << "Type=Application\n"
            << "Name=Muonic.js\n"
            << "Exec=" << executable << " %u\n"
            << "Icon=" << iconPath.string() << "\n"
            << "NoDisplay=true\n"
            << "StartupWMClass=muonicjs\n"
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
    const fs::path shellAppDir = repoRoot / "app";

    if (muonic_cli::HandleInit(argc, argv, shellAppDir)) return 0;
    if (muonic_cli::HandleBuild(argc, argv, fs::path(exePath) / "muonic", repoRoot)) return 0;

    AppConfig cfg;
    std::string appDir = "";
    std::string entryFile = "";
    fs::path projectRoot;

    fs::path requestedPath;
    if (argc > 1) {
        requestedPath = fs::path(argv[1]);
    } else {
        // App empaquetada: doble clic en dist/<AppName>/<AppName>.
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

    /* En modo estático validamos la entrada aquí; en modo Node la decide
     * BrowserWindow.loadFile() y llega por IPC. */
    if (!nodeMode && !appDir.empty() &&
        !fs::exists(fs::path(appDir) / cfg.entry)) {
        std::cerr << "Error: Entry file '" << cfg.entry << "' not found." << std::endl;
        return 1;
    }

    setenv("MUONIC_APP_DIR", appDir.c_str(), 1);
    setenv("MUONIC_ENTRY_FILE", entryFile.c_str(), 1);
    setenv("MUONIC_WIN_TITLE", cfg.name.c_str(), 1);
    setenv("MUONIC_APP_VERSION", cfg.version.c_str(), 1);
    setenv("MUONIC_WIN_WIDTH", std::to_string(cfg.width).c_str(), 1);
    setenv("MUONIC_WIN_HEIGHT", std::to_string(cfg.height).c_str(), 1);
    setenv("MUONIC_WIN_FRAME", cfg.frame ? "true" : "false", 1);
    unsetenv("MUONIC_PRELOAD");
    unsetenv("MUONIC_LOAD_URL");

    const std::string fullBinPath = std::string(exePath) + "/muonic";
    setenv("MUONIC_BIN_PATH", fullBinPath.c_str(), 1);

    char geckoDir[PATH_MAX], geckoBin[PATH_MAX], appIni[PATH_MAX];
    snprintf(geckoDir, sizeof(geckoDir), "%s/../vendor/gecko/bin", exePath);
    snprintf(geckoBin, sizeof(geckoBin), "%s/firefox", geckoDir);
    snprintf(appIni, sizeof(appIni), "%s/../app/application.ini", exePath);

    if (access(geckoBin, X_OK) == -1) {
        snprintf(geckoDir, sizeof(geckoDir), "./vendor/gecko/bin");
        snprintf(geckoBin, sizeof(geckoBin), "%s/firefox", geckoDir);
        snprintf(appIni, sizeof(appIni), "./app/application.ini");
    }

    const pid_t mainPid = getpid();
    IpcServer ipc("/tmp/muonic-ipc-" + std::to_string(mainPid) + ".sock");
    if (nodeMode) ipc.enableWorker();

    ipc.setHandler("ping", [](const std::string&) {
        return std::string("pong from Muonic C++ Main Process");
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

    ipc.setHandler("muonic:window", [&ipc](const std::string& data) {
        const auto fields = IpcServer::decodeObject(data);
        IpcServer::WindowConfig config;
        auto get = [&fields](const std::string& key, const std::string& fallback) {
            const auto it = fields.find(key);
            return it == fields.end() ? fallback : it->second;
        };
        config.title = get("title", "Muonic.js");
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

    ipc.setHandler("muonic:expose", [&ipc](const std::string& data) {
        ipc.setExposedApi(data);
        return std::string("ok");
    });

    ipc.setHandler("muonic:preloadState", [&ipc](const std::string&) {
        return ipc.exposedApi();
    });

    ipc.setHandler("muonic:windowAction", [&ipc](const std::string& data) {
        ipc.queueWindowAction(data);
        return std::string("ok");
    });

    ipc.setHandler("muonic:takeWindowAction", [&ipc](const std::string&) {
        return ipc.takeWindowAction();
    });

    ipc.setHandler("muonic:quit", [&ipc](const std::string&) {
        ipc.requestQuit();
        return std::string("ok");
    });

    auto runZenity = [](const char* command) {
        FILE* pipe = popen(command, "r");
        if (!pipe) throw std::runtime_error("No se pudo iniciar zenity");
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
        if (url.empty()) throw std::runtime_error("URL vacía");
        const pid_t child = fork();
        if (child == 0) {
            execlp("xdg-open", "xdg-open", url.c_str(), (char*)NULL);
            _exit(127);
        }
        if (child < 0) throw std::runtime_error("fork() falló");
        int status = 0;
        waitpid(child, &status, 0);
        if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
            throw std::runtime_error("xdg-open devolvió un error");
        }
        return std::string("opened: ") + url;
    });

    ipc.setHandler("dialog:openFile", [runZenity](const std::string&) {
        return runZenity("zenity --file-selection 2>/dev/null");
    });

    ipc.setHandler("dialog:saveFile", [runZenity](const std::string&) {
        return runZenity("zenity --file-selection --save 2>/dev/null");
    });

    ipc.setHandler("fs:readText", [](const std::string& path) {
        if (path.empty()) throw std::runtime_error("Ruta vacía");
        std::ifstream file(path, std::ios::binary);
        if (!file.is_open()) throw std::runtime_error("No se pudo leer: " + path);
        std::stringstream contents;
        contents << file.rdbuf();
        return contents.str();
    });

    ipc.setHandler("fs:writeText", [](const std::string& data) {
        const auto args = IpcServer::decodeStringArray(data);
        if (args.size() != 2) {
            throw std::runtime_error("fs:writeText espera [path, content]");
        }
        std::ofstream file(args[0], std::ios::binary | std::ios::trunc);
        if (!file.is_open()) {
            throw std::runtime_error("No se pudo escribir: " + args[0]);
        }
        file << args[1];
        if (!file) throw std::runtime_error("Error al escribir: " + args[0]);
        return std::string("ok");
    });

    ipc.start();
    setenv("MUONIC_IPC_SOCKET", ipc.path().c_str(), 1);
    if (nodeMode) {
        setenv("MUONIC_IPC_WORKER_SOCKET", ipc.workerPath().c_str(), 1);
        setenv("MUONIC_NODE_MODE", "1", 1);
    } else {
        unsetenv("MUONIC_NODE_MODE");
    }

    std::cout << "[MuonicJS] Main Process started." << std::endl;
    std::cout << "[MuonicJS] Mode: " << (nodeMode ? "Node.js" : "static") << std::endl;

    pid_t nodePid = -1;
    if (nodeMode) {
        const fs::path packagesDir = fs::weakly_canonical(
            fs::path(exePath) / "packages");
        std::string nodePath = packagesDir.string();
        if (const char* existing = getenv("NODE_PATH")) {
            nodePath += ":" + std::string(existing);
        }
        nodePid = fork();
        if (nodePid == 0) {
            setenv("NODE_PATH", nodePath.c_str(), 1);
            execlp("node", "node", nodeEntry.c_str(), (char*)NULL);
            perror("execlp(node)");
            _exit(127);
        } else if (nodePid < 0) {
            perror("fork(node)");
            ipc.stop();
            return 1;
        }

        // Esperamos a que main.js envíe la configuración de BrowserWindow.
        for (int i = 0; i < 400 && !ipc.hasWindowConfig() && !ipc.quitRequested(); ++i) {
            int nodeStatus = 0;
            if (waitpid(nodePid, &nodeStatus, WNOHANG) == nodePid) {
                std::cerr << "[MuonicJS] Node terminó antes de crear la ventana ("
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
            std::cerr << "[MuonicJS] BrowserWindow no envió configuración." << std::endl;
            return 1;
        }

        const IpcServer::WindowConfig window = ipc.windowConfig();
        cfg.name = window.title;
        cfg.width = window.width;
        cfg.height = window.height;
        cfg.frame = window.frame;
        cfg.icon = window.icon;
        entryFile = window.entry.empty() ? "index.html" : window.entry;

        setenv("MUONIC_APP_DIR", appDir.c_str(), 1);
        setenv("MUONIC_ENTRY_FILE", entryFile.c_str(), 1);
        setenv("MUONIC_WIN_TITLE", cfg.name.c_str(), 1);
        setenv("MUONIC_WIN_WIDTH", std::to_string(cfg.width).c_str(), 1);
        setenv("MUONIC_WIN_HEIGHT", std::to_string(cfg.height).c_str(), 1);
        setenv("MUONIC_WIN_FRAME", cfg.frame ? "true" : "false", 1);
        if (!window.preload.empty()) {
            setenv("MUONIC_PRELOAD", window.preload.c_str(), 1);
        }
        if (!window.url.empty()) {
            setenv("MUONIC_LOAD_URL", window.url.c_str(), 1);
        }
        std::cout << "[MuonicJS] Window: " << cfg.name << " "
                  << cfg.width << "x" << cfg.height << std::endl;
    }

    const char* profile = "/tmp/muonic-profile";
    const fs::path iconPath = ResolveIcon(cfg.icon, appDir, shellAppDir);
    setenv("MUONIC_WIN_ICON", iconPath.string().c_str(), 1);
    WriteDesktopFile(iconPath, fullBinPath);
    PrepareProfile(profile, shellAppDir, !cfg.frame);

    std::cout << "[MuonicJS] Icon: " << iconPath.string() << std::endl;
    if (!appDir.empty()) {
        std::cout << "[MuonicJS] Loading: " << appDir << "/" << entryFile << std::endl;
    } else {
        std::cout << "[MuonicJS] Loading welcome screen..." << std::endl;
    }

    pid_t geckoPid = fork();
    if (geckoPid == 0) {
        setenv("LD_LIBRARY_PATH", geckoDir, 1);
        if (getenv("MUONIC_DEBUG")) {
            execl(geckoBin, geckoBin, "-app", appIni, "-profile", profile,
                  "-no-remote", "-jsconsole", (char*)NULL);
        } else {
            execl(geckoBin, geckoBin, "-app", appIni, "-profile", profile,
                  "-no-remote", (char*)NULL);
        }
        perror("execl");
        _exit(127);
    } else if (geckoPid < 0) {
        perror("fork(gecko)");
        if (nodePid > 0) { kill(nodePid, SIGTERM); waitpid(nodePid, nullptr, 0); }
        ipc.stop();
        return 1;
    }

    int geckoStatus = 0;
    waitpid(geckoPid, &geckoStatus, 0);

    if (nodePid > 0) {
        kill(nodePid, SIGTERM);
        waitpid(nodePid, nullptr, 0);
    }
    ipc.stop();
    return WIFEXITED(geckoStatus) ? WEXITSTATUS(geckoStatus) : 1;
}
