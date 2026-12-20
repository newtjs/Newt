#pragma once






#include <filesystem>
#include <cctype>
#include <fstream>
#include <iostream>
#include <regex>
#include <sstream>
#include <string>
#include <vector>
#include <algorithm>

#ifndef NEWT_VERSION
#define NEWT_VERSION "dev"
#endif

namespace fs = std::filesystem;

namespace newt_cli {

inline void PrintVersion() {
    std::cout << NEWT_VERSION << std::endl;
}

inline void PrintHelp() {
    std::cout
        << "Newt.js " << NEWT_VERSION << " - desktop applications with Gecko + Node.js\n"
        << "\n"
        << "Usage:\n"
        << "  newt --version             Print version\n"
        << "  newt --help                Print this message\n"
        << "  newt <path>                Run the app in <path> (defaults to '.')\n"
        << "  newt init [path]           Initialize a Newt.js project\n"
        << "  newt build [path]          Build a distributable app\n"
        << "\n"
        << "Docs: https://newt.js.org\n";
}

inline std::string ReadFile(const fs::path& path);

struct PackageInfo {
    std::string name;
    std::string version;
    std::string newt;

};


inline std::string ExtractObject(const std::string& json, const std::string& key) {
    const std::string needle = "\"" + key + "\"";
    const size_t keyPos = json.find(needle);
    if (keyPos == std::string::npos) return "";
    const size_t colon = json.find(':', keyPos + needle.size());
    if (colon == std::string::npos) return "";
    const size_t start = json.find('{', colon + 1);
    if (start == std::string::npos) return "";

    int depth = 0;
    bool inString = false;
    bool escaped = false;
    for (size_t i = start; i < json.size(); ++i) {
        const char c = json[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (c == '\\') escaped = true;
            else if (c == '"') inString = false;
            continue;
        }
        if (c == '"') inString = true;
        else if (c == '{') ++depth;
        else if (c == '}') {
            if (--depth == 0) return json.substr(start, i - start + 1);
        }
    }
    return "";
}

inline std::string JsonString(const std::string& json, const std::string& key,
                              const std::string& fallback = "") {
    try {
        const std::regex re("\"" + key + "\"\\s*:\\s*\"([^\"]*)\"");
        std::smatch match;
        if (std::regex_search(json, match, re)) return match[1].str();
    } catch (...) {}
    return fallback;
}

inline int JsonInt(const std::string& json, const std::string& key, int fallback = 0) {
    try {
        const std::regex re("\"" + key + "\"\\s*:\\s*(-?\\d+)");
        std::smatch match;
        if (std::regex_search(json, match, re)) return std::stoi(match[1].str());
    } catch (...) {}
    return fallback;
}

inline bool JsonBool(const std::string& json, const std::string& key, bool fallback) {
    try {
        const std::regex re("\"" + key + "\"\\s*:\\s*(true|false)");
        std::smatch match;
        if (std::regex_search(json, match, re)) return match[1].str() == "true";
    } catch (...) {}
    return fallback;
}


inline fs::path FindDefaultIcon(const fs::path& shellAppDir) {
    const fs::path iconsDir = shellAppDir / "chrome" / "icons" / "default";
    for (const char* name : {"newt-window.png", "default.png"}) {
        const fs::path candidate = iconsDir / name;
        if (fs::exists(candidate)) return candidate;
    }
    std::error_code ec;
    for (fs::recursive_directory_iterator it(iconsDir, ec), end;
         it != end; it.increment(ec)) {
        if (it->is_regular_file(ec) && it->path().extension() == ".png") {
            return it->path();
        }
    }
    return fs::path();
}

inline PackageInfo ReadPackageJson(const fs::path& path) {
    PackageInfo info;
    const std::string content = ReadFile(path);
    info.name = JsonString(content, "name");
    info.version = JsonString(content, "version");
    info.newt = ExtractObject(content, "newt");
    return info;
}

inline std::string Sanitize(const std::string& value) {
    std::string out;
    for (char c : value) {
        if (std::isalnum(static_cast<unsigned char>(c))) out += c;
        else if (!out.empty() && out.back() != '-') out += '-';
    }
    while (!out.empty() && out.back() == '-') out.pop_back();
    std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) {
        return std::tolower(c);
    });
    return out.empty() ? "newt-app" : out;
}

inline void WriteFile(const fs::path& path, const std::string& contents,
                      bool overwrite = false) {
    if (!overwrite && fs::exists(path)) return;
    std::error_code ec;
    fs::create_directories(path.parent_path(), ec);
    std::ofstream file(path, std::ios::trunc);
    if (file.is_open()) file << contents;
}

inline std::string ReadFile(const fs::path& path) {
    std::ifstream file(path);
    if (!file.is_open()) return "";
    std::stringstream buffer;
    buffer << file.rdbuf();
    return buffer.str();
}

inline bool HandleInit(int argc, char* argv[], const fs::path& shellAppDir) {
    if (argc < 2 || std::string(argv[1]) != "init") return false;

    const fs::path target = argc > 2
        ? fs::absolute(fs::path(argv[2]))
        : fs::current_path();
    const std::string folderName = target.filename().string();
    const std::string name = folderName.empty() ? "newt-app" : folderName;

    std::error_code ec;
    fs::create_directories(target / "assets", ec);
    fs::create_directories(target / "src", ec);

    WriteFile(target / "package.json",
        "{\n"
        "  \"name\": \"" + name + "\",\n"
        "  \"version\": \"1.0.0\",\n"
        "  \"main\": \"main.js\",\n"
        "  \"scripts\": {\n"
        "    \"start\": \"newt .\"\n"
        "  },\n"
        "  \"newt\": {\n"
        "    \"width\": 1000,\n"
        "    \"height\": 700,\n"
        "    \"frame\": true,\n"
        "    \"icon\": \"assets/icon.png\",\n"
        "    \"entry\": \"src/index.html\"\n"
        "  }\n"
        "}\n");

    WriteFile(target / ".newtignore",
        ".git/\ndist/\n*.log\n.DS_Store\n");

    WriteFile(target / "main.js",
        "'use strict';\n\n"
        "const { app, BrowserWindow, ipcMain } = require('@newtjs/newt');\n\n"
        "app.whenReady().then(() => {\n"
        "  ipcMain.handle('app:info', () => ({\n"
        "    name: app.getName(),\n"
        "    version: app.getVersion(),\n"
        "    platform: process.platform\n"
        "  }));\n\n"
        "  const win = new BrowserWindow({\n"
        "    width: 1000,\n"
        "    height: 700,\n"
        "    title: app.getName(),\n"
        "    frame: true,\n"
        "    icon: 'assets/icon.png',\n"
        "    preload: 'preload.js'\n"
        "  });\n"
        "  win.loadFile('src/index.html');\n"
        "});\n");

    WriteFile(target / "preload.js",
        "'use strict';\n\n"
        "const { contextBridge, ipcRenderer } = require('@newtjs/newt');\n\n"
        "contextBridge.exposeInMainWorld('api', {\n"
        "  getInfo: () => ipcRenderer.invoke('app:info'),\n"
        "  platform: process.platform\n"
        "});\n");

    WriteFile(target / "src" / "index.html",
        "<!DOCTYPE html>\n"
        "<html lang=\"en\">\n"
        "<head>\n"
        "  <meta charset=\"UTF-8\" />\n"
        "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n"
        "  <title>" + name + "</title>\n"
        "  <link rel=\"stylesheet\" href=\"styles.css\" />\n"
        "</head>\n"
        "<body>\n"
        "  <main>\n"
        "    <h1>" + name + "</h1>\n"
        "    <p>Your Newt.js app is ready.</p>\n"
        "    <pre id=\"info\">Loading information…</pre>\n"
        "  </main>\n"
        "  <script>\n"
        "    async function init() {\n"
        "      if (!window.api) { setTimeout(init, 100); return; }\n"
        "      const info = await window.api.getInfo();\n"
        "      document.getElementById('info').textContent =\n"
        "        JSON.stringify(info, null, 2);\n"
        "    }\n"
        "    init();\n"
        "  </script>\n"
        "</body>\n"
        "</html>\n");

    WriteFile(target / "src" / "styles.css",
        ":root { color-scheme: dark; }\n"
        "* { box-sizing: border-box; margin: 0; padding: 0; }\n"
        "body {\n"
        "  min-height: 100vh; display: flex; align-items: center;\n"
        "  justify-content: center; background: #1c1815; color: #f4f1ee;\n"
        "  font-family: system-ui, -apple-system, sans-serif;\n"
        "}\n"
        "main { text-align: center; }\n"
        "h1 { color: #facc15; margin-bottom: 8px; }\n"
        "p { color: #9e958e; margin-bottom: 20px; }\n"
        "pre {\n"
        "  padding: 16px 20px; background: #25201c;\n"
        "  border: 1px solid #38302a; border-radius: 6px;\n"
        "  color: #facc15; text-align: left;\n"
        "}\n");

    const fs::path defaultIcon = FindDefaultIcon(shellAppDir);
    if (!defaultIcon.empty()) {
        std::error_code copyError;
        fs::copy_file(defaultIcon, target / "assets" / "icon.png",
                      fs::copy_options::overwrite_existing, copyError);
    }

    std::cout << "[NewtJS] Project created at " << target.string() << std::endl;
    std::cout << "Next step:" << std::endl;
    if (target == fs::current_path()) {
        std::cout << "  newt ." << std::endl;
    } else {
        std::cout << "  cd " << target << " && newt ." << std::endl;
    }
    return true;
}

inline std::vector<std::string> LoadIgnorePatterns(const fs::path& projectDir) {
    std::vector<std::string> patterns;
    const std::string content = ReadFile(projectDir / ".newtignore");
    std::istringstream stream(content);
    std::string line;
    while (std::getline(stream, line)) {
        while (!line.empty() && (line.front() == ' ' || line.front() == '\t')) {
            line.erase(line.begin());
        }
        while (!line.empty() && (line.back() == ' ' || line.back() == '\r')) {
            line.pop_back();
        }
        if (line.empty() || line[0] == '#') continue;
        patterns.push_back(line);
    }
    return patterns;
}

inline bool IsIgnored(const fs::path& relative, bool isDirectory,
                      const std::vector<std::string>& patterns) {
    const std::string path = relative.generic_string();
    if (path == "dist" || path.rfind("dist/", 0) == 0) return true;

    for (const std::string& pattern : patterns) {
        if (!pattern.empty() && pattern.back() == '/') {
            const std::string dir = pattern.substr(0, pattern.size() - 1);
            if (path == dir || path.rfind(dir + "/", 0) == 0) return true;
            continue;
        }
        if (pattern.rfind("*.", 0) == 0) {
            const std::string extension = pattern.substr(1);
            if (path.size() >= extension.size() &&
                path.compare(path.size() - extension.size(),
                             extension.size(), extension) == 0) {
                return true;
            }
            continue;
        }
        if (path == pattern) return true;
        const std::string prefix = pattern + "/";
        if (path.rfind(prefix, 0) == 0) return true;
    }
    return false;
}

inline void CopyTree(const fs::path& source, const fs::path& destination) {
    if (!fs::exists(source)) return;
    std::error_code ec;
    fs::create_directories(destination, ec);
    fs::copy(source, destination, fs::copy_options::recursive |
                                  fs::copy_options::overwrite_existing, ec);
}



inline void RemoveInternalBackups(const fs::path& root) {
    std::error_code ec;
    if (!fs::exists(root, ec)) return;
    for (fs::recursive_directory_iterator it(root, ec), end; it != end; it.increment(ec)) {
        const std::string name = it->path().filename().string();
        if (!it->is_directory(ec) && name.size() > 4 &&
            name.compare(name.size() - 4, 4, ".bak") == 0) {
            fs::remove(it->path(), ec);
        }
    }
}

inline void CopyProject(const fs::path& source, const fs::path& destination,
                        const std::vector<std::string>& patterns,
                        const fs::path& relative = fs::path()) {
    std::error_code ec;
    for (fs::directory_iterator it(source, ec), end; it != end; it.increment(ec)) {
        const fs::path entryRelative = relative / it->path().filename();
        const bool directory = it->is_directory(ec);
        if (IsIgnored(entryRelative, directory, patterns)) continue;

        const fs::path target = destination / entryRelative;
        if (directory) {
            fs::create_directories(target, ec);
            CopyProject(it->path(), destination, patterns, entryRelative);
        } else {
            fs::create_directories(target.parent_path(), ec);
            fs::copy_file(it->path(), target,
                          fs::copy_options::overwrite_existing, ec);
        }
    }
}

inline bool HandleBuild(int argc, char* argv[], const fs::path& exePath,
                        const fs::path& repoRoot) {
    if (argc < 2 || std::string(argv[1]) != "build") return false;

    const fs::path project = fs::weakly_canonical(
        argc > 2 ? fs::absolute(fs::path(argv[2])) : fs::current_path());

    const PackageInfo package = ReadPackageJson(project / "package.json");
    const std::string legacyMuonic = ReadFile(project / "muonic.json");
    const std::string newtJson = ReadFile(project / "newt.json");

    std::string appName = package.name;
    if (appName.empty()) appName = JsonString(newtJson, "name");
    if (appName.empty()) appName = JsonString(legacyMuonic, "name");
    if (appName.empty()) appName = project.filename().string();

    std::string icon = JsonString(package.newt, "icon");
    if (icon.empty()) icon = JsonString(newtJson, "icon");
    if (icon.empty()) icon = JsonString(legacyMuonic, "icon", "assets/icon.png");
    appName = Sanitize(appName);

    const fs::path output = project / "dist" / appName;
    std::error_code ec;
    fs::remove_all(output, ec);
    fs::create_directories(output, ec);

    

    const fs::path packagedBinary = output / appName;
    fs::copy_file(exePath, packagedBinary,
                  fs::copy_options::overwrite_existing, ec);
    fs::permissions(packagedBinary, fs::perms::owner_all |
                                    fs::perms::group_read |
                                    fs::perms::group_exec |
                                    fs::perms::others_read |
                                    fs::perms::others_exec, ec);

    

    const fs::path bundledRuntime = repoRoot / "vendor" / "newt-runtime";
    if (fs::exists(bundledRuntime / "bin" / "firefox")) {
        CopyTree(bundledRuntime, output / "vendor" / "newt-runtime");
    } else {
        CopyTree(repoRoot / "vendor" / "gecko" / "bin",
                 output / "vendor" / "gecko" / "bin");
    }
    CopyTree(repoRoot / "app", output / "app");
    CopyTree(repoRoot / "packages", output / "packages");
    RemoveInternalBackups(output / "app");
    RemoveInternalBackups(output / "packages");

    

    fs::create_directories(output / "resources" / "app", ec);
    CopyProject(project, output / "resources" / "app",
                LoadIgnorePatterns(project));

    

    const fs::path projectIcon = project / icon;
    if (fs::exists(projectIcon)) {
        const fs::path iconsDir = output / "app" / "chrome" / "icons" / "default";
        fs::create_directories(iconsDir, ec);
        fs::copy_file(projectIcon, iconsDir / "newt-window.png",
                      fs::copy_options::overwrite_existing, ec);
        fs::copy_file(projectIcon, iconsDir / "default.png",
                      fs::copy_options::overwrite_existing, ec);
    }

    std::cout << "[NewtJS] Build ready: " << (output / appName).string() << std::endl;
    return true;
}

}  

