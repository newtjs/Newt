# Newt tests

Automated runtime tests: unit (no Gecko) and integration (launch the real
runtime). Exit code is non-zero if any test fails.

## Dependencies

- Node.js ≥ 20 (the one in `vendor/newt-runtime/bin` or the system one).
- Python 3 (standard library only) for the fixture server.
- To build: `cmake -B build && cmake --build build` (leaves `build/newt`).
- Gecko 161.0.1 runtime in `vendor/newt-runtime/`: `bash scripts/fetch-gecko.sh`
  (downloads the pinned `v161.0.1-gecko` asset from the Newt-Runtime repo).
- Integration: X11/Wayland display server. CI uses Xvfb + dbus.
  Synthetic clicks (in-page navigation events and menus) need `gcc` with
  `libX11`/`libXtst`; the runner builds the helper itself.

## Commands

```sh
cmake -B build && cmake --build build
bash tests/run-all.sh unit          # unit only (no Gecko, no display)
bash tests/run-all.sh integration   # integration with the real runtime
bash tests/run-all.sh all           # everything (default)
```

Useful variables: `NAV_PORT` (fixture server port, default 18766),
DISPLAY must be set for integration (e.g. Xvfb via `xvfb-run`).

## Structure

- `tests/unit/` — tests without Gecko: IPC/UTF-8 transport over local Unix
  sockets (`utf8-ipc.test.js`).
- `tests/integration/<probe>/` — minimal apps that run the real runtime
  and report `[NAME] SUMMARY x/y PASS` before exiting via `app.quit()`:
  - `api` — public API, single window, `WebContents`, events, `destroy()`.
  - `ipc` — `invoke/handle`, `on/once`, `removeListener/off`, Unicode.
  - `nav-events` — full navigation events (normal, redirect, 404,
    DNS, refused ×2, stop, supersede, subresource, hash/push/replace, SPA
    back/forward, reload, iframe, two views, initial `about:blank`).
  - `menu-persist` — persistent checkbox/radio `checked` on one `Menu`
    instance (self-calibrating XTest clicks).
  - `lifecycle` — `app.quit()` before/after `BrowserWindow` (×3) and by
    signal to the launcher; the runner checks no orphan processes remain.
  - `clipboard-dialog` — clipboard and dialog options against fake binaries
    (`tests/fixtures/fakebin/`) that record argv/input.
- `tests/run-all.sh` seeds the `permissions` probe profile with a deterministic
  geolocation provider (`POST /geo` on the fixture server).
- `tests/fixtures/server.py` — local HTTP server (no Internet) with
  controlled routes: normal, redirect, slow, 404, broken subresource,
  iframe, SPA and test geolocation.
- `tests/helpers/xtest-click.c` — synthetic click helper (XTest).

Each integration probe runs with a timeout, an isolated profile (temporary
`HOME` per run) and cleanup on exit. The runner fails if any process under
that HOME (orphans) remains after each test.

## CI

`.github/workflows/tests.yml` runs on every PR and on `v*` tags: it installs
dependencies, downloads the pinned runtime, builds with CMake and runs
`tests/run-all.sh all` under Xvfb + dbus. No `continue-on-error`: any
failure marks the workflow as failed.

Known limitation: closing via the X button requires real window
decorations (under Xvfb without a WM the synthetic click does not close),
so it is not automated; the lifecycle battery covers `quit()` before/after
the window and signalling the launcher, which exercise the same ordered
shutdown. X-button close was verified manually in Stage 1.
