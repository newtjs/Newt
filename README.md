<div align="center">

<img width="1500" height="500" alt="Newt JSBanner" src="https://github.com/user-attachments/assets/404ff0e0-c572-4dc8-b1b7-49bfbb774200" />

# **Your desktop. Your interface.**

**Powered by Gecko and Node.js.**

[![npm](https://img.shields.io/npm/v/@newtjs/newt?style=flat)](https://www.npmjs.com/package/@newtjs/newt)
[![License](https://img.shields.io/npm/l/@newtjs/newt?style=flat)](LICENSE)
[![Last Commit](https://img.shields.io/github/last-commit/newtjs/Newt?style=flat)](https://github.com/newtjs/Newt/commits/main)

[Website](https://newt.js.org) · [Documentation](packages/newt/GUIDE.md) · [npm Package](https://www.npmjs.com/package/@newtjs/newt) · [Runtime](https://github.com/newtjs/Newt-Runtime) · [Releases](https://github.com/newtjs/Newt/releases)

</div>

---

## What is Newt.js?

Newt.js is a desktop application framework for **Linux x64**, powered by the Gecko engine and Node.js.

It provides the native application infrastructure, window management and web rendering capabilities while leaving the interface entirely in your hands.

Build your own application chrome, navigation, toolbars and experiences using HTML, CSS and JavaScript.

> **Newt.js is not a browser. It's a framework for building your own desktop applications.**

---

## Features

| Feature | Description |
|---|---|
| **Gecko Engine** | Web rendering powered by Mozilla's Gecko engine. |
| **Node.js Main Process** | Build your application logic using Node.js. |
| **BrowserWindow** | Create the native application window (one per process in 1.0.3). |
| **WebContentsView** | Embed and control Gecko-powered web content. |
| **IPC** | Communicate between the native host, Node.js main process and renderer. |
| **Preload & Context Bridge** | Explicitly expose application APIs to web pages. |
| **Sessions** | Manage session partitions, cookies and storage isolation. |
| **Downloads** | Observe download progress and cancel downloads. |
| **Permissions** | Handle geolocation and notification decisions; media requests are denied. |
| **Native Integration** | Optional clipboard, dialog, shell and menu integrations on Linux. |
| **Application Packaging** | Build self-contained Linux applications. |

---

## Philosophy

- **Your interface, your rules.** Newt.js doesn't impose browser UI, tabs or navigation controls.
- **Web technologies for the interface.** Use HTML, CSS and JavaScript to create your application's experience.
- **Node.js for application logic.** Keep native application logic outside the web renderer.
- **Explicit communication.** Pages don't receive unrestricted Node.js access. Expose only the APIs your application needs.
- **A pinned runtime.** Every Newt.js release uses a specific Gecko runtime.
- **Predictable behavior.** Application builds include their own runtime instead of depending on whichever Gecko happens to be installed on the system.

---

## Quick start

### Requirements

- Linux x64 with glibc >= 2.35 (Ubuntu 22.04+, Debian 12+, Fedora 36+, RHEL 9+).
- Node.js 22.24.0 or newer (verified with Node.js 22.24.0 and 24.22.1).
- npm.
- Required system libraries: glibc, GTK 3, libdbus-1, ALSA, ATK/AT-SPI, cairo/pango, `libxcb-shape0`, `libxcb-xfixes0`, `libxkbcommon`, `libxrandr` and Wayland client libraries.

Newt.js includes its own Node.js and Gecko runtime in built applications. System libraries such as GTK are not bundled.

### Installation

```bash
mkdir -p "my app" && cd "my app"

npm init -y

npm install @newtjs/newt@1.0.3

npx newt init .
```

Both `require('newt')` and `require('@newtjs/newt')` resolve in generated apps and point to the same module instance. The `newt` name is a supported alias; `@newtjs/newt` is the canonical package name. Use either import style consistently within an application.

### Run in development

```bash
npx newt .
```

### Build your application

```bash
npx newt build .
```

Your self-contained application will be generated in:

```text
dist/<app>/
```

Run it with:

```bash
./dist/<app>/<app>
```

---

## Architecture

Newt.js separates application logic, the native host and web rendering.

```mermaid
flowchart TD
    A["Application (main.js)"]
    B["Newt.js API (Node.js)"]
    C["Authenticated Unix Socket IPC"]
    D["Newt.js native host (C++)"]
    E["Gecko Renderer"]
    F["Preload & contextBridge"]
    G["Application Web UI"]

    A --> B
    B <--> C
    C <--> D
    D <--> E
    F --> G
    E --> F
```

### Main components

- **Newt.js native host:** Native C++ launcher and window infrastructure.
- **Node.js:** Application logic and Newt.js API.
- **Gecko:** Web rendering engine.
- **Preload:** Controlled communication between the application and web content.
- **IPC:** Authenticated communication between the native host and Node.js.

---

## API overview

Newt.js exposes an application-oriented API inspired by desktop application frameworks.

| Module | Purpose |
|---|---|
| `app` | Application lifecycle. |
| `BrowserWindow` | Native application window. |
| `View` / `WebContentsView` | View geometry and Gecko-backed web content. |
| `WebContents` | Navigation and renderer interaction (`view.webContents`). |
| `ipcMain` / `ipcRenderer` | Inter-process communication. |
| `contextBridge` | Controlled API exposure. |
| `session` | Session partitions and cookies. |
| `downloads` / `DownloadItem` | Download events and cancellation. |
| `Menu` / `MenuItem` | Native menus and context menus. |
| `clipboard`, `dialog`, `shell` | Optional Linux integrations. |

See the [complete API guide](packages/newt/GUIDE.md).

---

## Newt-Runtime

Newt.js uses a separately maintained Gecko runtime distribution.

[**Newt-Runtime →**](https://github.com/newtjs/Newt-Runtime)

The runtime repository provides independently distributed Gecko builds, allowing developers to work with and modify the underlying engine without depending on Newt.js releases.

Newt.js pins a specific runtime version for each framework release to maintain reproducible builds.

**Runtime currently used by Newt.js 1.0.3:**

```text
Gecko 161.0.1
v161.0.1-gecko
```

---

## Versioning

Newt.js uses a release strategy that separates framework improvements from Gecko runtime generations.

- **Major releases:** Adopt a new Gecko generation.
- **Minor releases:** Introduce compatible framework features and improvements.
- **Patch releases:** Fix bugs and address smaller issues.

The Gecko runtime is pinned independently within every Newt.js release.

See [GitHub Releases](https://github.com/newtjs/Newt/releases).

---

## Project structure

```text
Newt/
├── app/                  # Gecko application shell
├── packages/newt/        # Node.js API, CLI and npm package
├── src/                  # Native C++ launcher
├── tests/                # Unit, integration and packaging tests
├── scripts/              # Build and runtime utilities
├── vendor/               # Fetched runtime dependencies (gitignored)
├── CMakeLists.txt
├── runtime.json
└── .github/
    └── workflows/        # CI and release automation
```

---

## Development

Clone the repository:

```bash
git clone https://github.com/newtjs/Newt.git
cd Newt
```

Fetch the pinned Gecko runtime:

```bash
bash scripts/fetch-gecko.sh
```

Build the native launcher:

```bash
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release
```

Run the test suite:

```bash
bash tests/run-all.sh all
```

Run packaging tests:

```bash
node tests/packaging/run.js
```

### Publishing

npm Trusted Publishing requires Node.js 22.14.0 or newer and npm 11.5.1 or newer. These are publishing requirements, not runtime requirements for users.

The release workflow builds the launcher on `ubuntu-22.04`, stages it into
`packages/newt/bin/newt-linux-x64`, verifies the glibc floor and publishes the
npm package from that staged tree. A local `npm publish` also checks the
launcher and fails if it requires glibc newer than 2.35.

---

## Contributing

Issues and pull requests are welcome!

Before proposing a change, consider:

- Does it improve the desktop application development experience?
- Does it preserve the separation between Node.js and web content?
- Does it introduce unnecessary browser functionality?
- Is the feature worth its long-term maintenance cost?

Newt.js prioritizes a clear architecture, explicit APIs and predictable behavior.

---

## License

Newt.js is distributed under the [MIT License](LICENSE).

<div align="center">

---

**Your desktop. Your interface.**

Built with Gecko and Node.js.

[Website](https://newt.js.org) · [GitHub](https://github.com/newtjs/Newt) · [npm](https://www.npmjs.com/package/@newtjs/newt) · [Newt-Runtime](https://github.com/newtjs/Newt-Runtime)

</div>
