# Newt.js

Newt.js is a desktop application framework for Linux x64 built on the
Gecko 161.0.1 engine with a Node.js main process. It provides the UI shell
and native integration for web views while you build the application chrome
(tabs, toolbar, navigation) with HTML and Node.js.

- Website: https://newt.js.org
- Repository: https://github.com/newtjs/Newt
- Runtime: https://github.com/newtjs/Newt-Runtime
- Package: `@newtjs/newt@1.0.3`
- Full API guide: [GUIDE.md](GUIDE.md)

## Requirements

- Linux x64 with glibc >= 2.35 (Ubuntu 22.04+, Debian 12+, Fedora 36+, RHEL 9+).
- Node.js 22.24.0 or newer and npm to install the package and run the
  `newt` CLI (verified with Node.js 22.24.0 and 24.22.1). Built applications
  are self-contained and ship their own Node.js and Gecko runtime.
- Publishing with npm Trusted Publishing requires Node.js 22.14.0 or newer
  and npm 11.5.1 or newer. These are publishing requirements, not runtime
  requirements for users.
- System libraries: glibc, GTK 3, libdbus-1, ALSA, ATK/AT-SPI, cairo/pango,
  X11/XCB (`libxcb-shape0`, `libxcb-xfixes0`), `libxkbcommon`, `libxrandr`,
  and Wayland client libraries. Newt is **not** dependency-free and does not
  bundle GTK or these system libraries.

## Installation

```bash
mkdir -p "my app" && cd "my app"
npm init -y
npm install @newtjs/newt@1.0.3
```

The package installs its runtime and downloads the pinned Gecko runtime
(`v161.0.1-gecko`) during `postinstall`.

## Quick start

```bash
npx newt init .      # adds main.js, preload.js, src/; updates package.json
npx newt .           # run in development
npx newt build .     # creates dist/<app>/
./dist/<app>/<app>   # run the self-contained application
```

A minimal main process using `BrowserWindow` and `WebContentsView`:

```js
const { app, BrowserWindow, WebContentsView } = require('@newtjs/newt');

app.whenReady().then(() => {
  const win = new BrowserWindow({
    title: 'My browser',
    width: 1100,
    height: 820,
    preload: 'preload.js'
  });
  win.loadFile('src/index.html');

  const view = new WebContentsView();
  view.setBounds({ x: 0, y: 76, width: 1100, height: 744 });
  win.contentView.addChildView(view);
  view.webContents.loadURL('https://example.com');
});
```

Both `require('newt')` and `require('@newtjs/newt')` resolve in generated
apps and point to the same module instance. The `newt` name is a supported
alias; `@newtjs/newt` is the canonical package name. Use either import style
consistently within an application. Application configuration lives in
`package.json` under the `newt` key.

## Documentation

See [GUIDE.md](GUIDE.md) for the complete reference: installation details,
runtime layout and environment variables, `BrowserWindow`, `View` and
`WebContentsView`, navigation and history, events, sessions, downloads,
permissions, context menus, preload and `contextBridge`, IPC, and the
`app` module.
