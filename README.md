# Newt.js

Newt.js is a desktop application framework for Linux x64 built on Gecko 161.0.1
with a Node.js main process.

- Repository: https://github.com/newtjs/Newt
- Runtime: https://github.com/newtjs/Newt-Runtime
- Package: `@newtjs/newt@1.0.0`

## Install and run an app

```bash
mkdir -p "my app" && cd "my app"
npm init -y
npm install @newtjs/newt@1.0.0
npx newt init .
npx newt .          # development
npx newt build .    # creates dist/<app>/
./dist/<app>/<app>  # self-contained
```

Both `require('newt')` and `require('@newtjs/newt')` work in generated apps.

`NEWT_RUNTIME_DIR` points to the installed runtime root
(`bin/newt`, `app/`, `packages/`, `vendor/newt-runtime/`). `NEWT_SKIP_DOWNLOAD=1`
uses an already prepared runtime.

Application configuration lives in `package.json` under the `newt` key.

## System requirements

Linux x64 with glibc, GTK 3, libdbus-1, ALSA, ATK/AT-SPI, cairo/pango,
X11/XCB and Wayland client libraries. Newt bundles its own Node.js and Gecko
161.0.1; it does not bundle GTK or other system libraries.

## Developing this repository

```bash
bash scripts/fetch-gecko.sh
cmake -B build && cmake --build build
bash tests/run-all.sh all
bash tests/packaging/run.js
```

The stable runtime pin is `v161.0.1-gecko`. Gecko 162 is not supported by 1.0.0.
