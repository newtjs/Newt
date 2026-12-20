# Newt.js — Gecko-based Web Runtime

Newt.js provides a thin integration layer between a Node.js application and
the Gecko engine. It gives you web views, navigation, page events and secure
messaging; you build the browser UI (tabs, address bar, bookmarks, download
list) yourself.

Web content is hosted by `WebContentsView`. The app window keeps its own HTML
document (the "app page"), which can use a preload script and `contextBridge`
to talk to Node.js.

## Installation (Linux x64)

Newt is published as `@newtjs/newt`. In app code the runtime name is `newt`:

```bash
mkdir -p "my app" && cd "my app"
npm init -y
npm install @newtjs/newt@1.0.3
npx newt init .     # adds main.js, preload.js, src/; updates package.json
npx newt .          # development
npx newt build .    # dist/<app>/
./dist/<app>/<app>  # self-contained application
```

`require('newt')` and `require('@newtjs/newt')` both resolve in generated
apps and point to the same module instance. The `newt` name is a supported
alias; `@newtjs/newt` is the canonical package name. Use either import style
consistently within an application.

### Required system libraries

Newt is **not** dependency-free. The bundled Gecko runtime needs a Linux x64
system with glibc >= 2.35 (Ubuntu 22.04+, Debian 12+, Fedora 36+, RHEL 9+),
GTK 3, libdbus-1, ALSA, ATK/AT-SPI, cairo/pango,
X11/XCB (`libxcb-shape0`, `libxcb-xfixes0`), `libxkbcommon`, `libxrandr` and
Wayland client libraries. The native launcher links only libstdc++/libc and
pthreads.

### Runtime layout and env vars

`NEWT_RUNTIME_DIR`, when set, is the **installed runtime root** used by both
Node and the native launcher:

```
<root>/bin/newt
<root>/app/application.ini
<root>/packages/newt/index.js
<root>/vendor/newt-runtime/bin/{firefox,node,libxul.so}
```

Without it, the launcher derives the same root from its own executable path.
The working directory is never used to select a runtime. `NEWT_SKIP_DOWNLOAD=1`
skips installation checks and is intended only for offline/prepared runtimes.
`NEWT_CORE_BINARY` and `NEWT_GECKO_ARCHIVE` are packaging-test overrides.

### Distribution pieces

Two artifacts are involved at install time:

- npm package `@newtjs/newt@1.0.3` — API, types, CLI, app shell, docs and
  the **embedded native core** (`bin/newt-linux-x64`), built from this
  source tree. The installer never downloads a Core release.
- Gecko runtime `v161.0.1-gecko` — downloaded with a pinned SHA256.

`runtime.json` therefore pins only Gecko. (The older published Core release
`v0.1.0` is incompatible with the 1.0 shell and is not referenced; a Core
`v1.0.0` release may be published from this tree at launch time for users
who prefer a standalone binary, but npm installation does not use it.)

### Data locations

- Gecko profile: `~/.config/newt/profiles/<app-slug>`.
- Node `app.getPath('userData')`: `~/.newt/<app-directory-name>` (stores
  `sessions.json` and other Newt state).
- Downloads: the default Gecko Downloads directory (`~/Downloads`).
- Desktop entry: `~/.local/share/applications/<app-slug>.desktop`.

### Known distribution limitations

- Gecko is pinned to 161.0.1; `application.ini` rejects 162.x.
- Camera/microphone and autoplay limitations from the runtime section still
  apply.
- X11/XTest-driven tests need a display; CI uses Xvfb/Openbox.

## Quick start

```js
const { app, BrowserWindow, WebContentsView } = require('@newtjs/newt');

app.whenReady().then(() => {
  const win = new BrowserWindow({
    title: 'My browser',
    width: 1100,
    height: 820,
    preload: 'preload.js'   // optional; exposes a safe API to the app page
  });
  win.loadFile('src/index.html');

  const view = new WebContentsView();
  view.setBounds({ x: 0, y: 76, width: 1100, height: 744 });
  win.contentView.addChildView(view);
  view.webContents.loadURL('https://example.com');
});
```

The app page (`src/index.html`) owns the toolbar and tabs and calls the API
exposed by `preload.js`. Gecko content lives in the child view; the two
documents are isolated from each other.

## BrowserWindow

| Method | Description |
| --- | --- |
| `loadFile(relativePath)` | Load the app page from a path relative to the app directory |
| `loadURL(url)` | Load the app page from a URL |
| `setTitle(title)` | Set the window title |
| `minimize()`, `maximize()`, `close()` | Window controls |
| `getSize()` | Current outer window size `{ width, height }` |
| `contentView` | Root `View` where child views are attached |
| `sendToRenderer(channel, ...args)` | Notify this window's renderer (preload `ipcRenderer.on` listeners) |

Events: `resize` (with the new size), `focus`, and `closed` — the latter
fires exactly once when the window closes, before the app-level `closed`
and `window-all-closed` events.

`BrowserWindow` is only the host window: `loadFile`/`loadURL` load the app
document, and `contentView` hosts child views. It has no `webContents`
property; web content lives in a `WebContentsView`. Newt 1.0.0 supports a
single `BrowserWindow` per process — creating a second one throws.

## View and WebContentsView

`View` is the container geometry API:

- `setBounds({ x, y, width, height })`, `getBounds()`
- `setVisible(visible)`
- `addChildView(view)`, `removeChildView(view)`, `children`

`WebContentsView` extends `View` and exposes `webContents`. Views are created
lazily when attached, have an ACK-aware lifecycle (`new → creating → created
→ destroying → destroyed`), can be detached and reattached, and `destroy()` is
idempotent.

## WebContents

### Navigation and history (per view)

```js
const wc = view.webContents;
await wc.loadURL('https://example.com');
await wc.loadFile('local.html');     // relative to the app directory
await wc.goBack();
await wc.goForward();
await wc.goToIndex(0);
await wc.goToOffset(-1);
wc.canGoBack(); wc.canGoForward(); wc.canGoToOffset(1);
await wc.reload();
await wc.reloadIgnoringCache();
wc.stop();

wc.navigationHistory.getAllEntries();  // [{ url, title }, ...]
wc.navigationHistory.getActiveIndex(); // 0-based, -1 if none
```

Each view has its own Gecko session history. It is not persisted across
sessions. `navigationHistory.clear()` is not implemented yet.

### Page information

`getURL()`, `getTitle()`, `setUserAgent(userAgent)`, and `focus()` to move
keyboard focus to this view's content (other views are unaffected).
`page-favicon-updated` delivers the favicon URLs declared by the current
document, once per distinct URL per load; pages without an icon emit
nothing.

### Events

```js
wc.on('did-start-loading', () => {});
wc.on('did-finish-load', () => {});
wc.on('did-stop-loading', () => {});
wc.on('did-fail-load', (event, params) => {});
wc.on('did-navigate', (event, url) => {});
wc.on('did-navigate-in-page', (event, url, isMainFrame) => {});
wc.on('page-title-updated', (event, title) => {});
wc.on('page-favicon-updated', (event, favicons) => {});
wc.on('context-menu', (event, params) => {});
```

`did-finish-load` fires only when the main document loads successfully.
Every load cycle ends with exactly one `did-stop-loading`, after either
`did-finish-load` or `did-fail-load`. On failure, `did-fail-load` receives
`{ errorCode, errorDescription, validatedURL, isMainFrame }` — a Gecko
nsresult and its name when available (both `null` for error-page failures
such as an immediate connection refusal), and the failed URL otherwise.
HTTP errors such as 404 are successful loads, not failures. Same-document
URL changes (hash, `history.pushState`/`replaceState`, SPA back/forward)
emit `did-navigate-in-page` instead of `did-navigate`.

`preventDefault()` on the `context-menu` event has no effect: the original
Gecko menu is already suppressed in the content process.

### Messaging

`WebContents` has no `send()` method: web pages receive no IPC. Communication
with the app renderer goes through `BrowserWindow.sendToRenderer()`
(Node → renderer notifications) and `ipcRenderer.invoke()` from the preload
script (renderer → Node requests).

### Page control

```js
await wc.executeJavaScript('document.title');      // -> serialized result
await wc.executeJavaScript('returningAPromise()'); // promises are awaited
wc.getZoomFactor();                                // 1.0 = 100%
await wc.setZoomFactor(1.5);                       // per-view, survives navigation
const key = await wc.insertCSS('h1 { color: red }');
await wc.removeCSS(key);                           // -> boolean
const { found } = await wc.findInPage('error', { caseSensitive: false });
await wc.stopFindInPage();
```

`executeJavaScript` runs in the page context (no `require`, `process` or
other Node/Chrome objects are exposed) and rejects with the page error when
the code throws. Results must be serializable plain values; functions,
`undefined` and DOM nodes resolve as `null`. If the view navigates or is
destroyed while a call is in flight, the promise rejects instead of
hanging. Zoom is per-view and is reapplied after each navigation of that
view. Inserted styles belong to the current document only: navigating to
another document drops them (zoom does not drop). `findInPage` uses the
Gecko in-page find and reports only whether a match was found — Gecko does
not expose a total match count, and Newt does not invent one.

## Sessions

A `Session` is a Gecko origin-attributes partition (`userContextId`)
inside the app profile: cookies, localStorage, IndexedDB and cache are
isolated per partition. It is not a separate Gecko profile.

```js
const { session, WebContentsView } = require('@newtjs/newt');

session.defaultSession;                          // userContextId 0 (the profile default)
const work = session.fromPartition('persist:work'); // stable id, persisted under userData
const tab = session.fromPartition('temp:tab');      // isolated id, never reused across runs

new WebContentsView({ session: work });          // session is fixed at creation
view.webContents.session === work;
```

- `fromPartition` accepts `persist:<name>` or `temp:<name>` (letters,
  digits, `.`, `_`, `-`; up to 64 chars) and throws on anything else.
  Repeated calls with the same partition return the same instance.
  Persistent ids are allocated sequentially and recorded in
  `sessions.json` under `app.getPath('userData')` (written atomically;
  a corrupt file is moved aside and rebuilt).
- A view's session cannot change after creation.
- `temp:` partitions have a **temporary identity only**: their data is
  not physically erased when the app exits and may remain in the
  profile. Do not treat them as private/ephemeral storage.
- `session.cookies.get/set/remove` operate only on that partition's
  cookie store (via Gecko's cookie service with the partition's
  origin attributes). There is no `flushStore`: Gecko persists cookies
  itself. `set` takes `{ url, name, value?, domain?, path?, secure?,
  httpOnly?, expirationDate? (seconds), sameSite? }`; `get` filters by
  `url`/`domain`/`name`/`path`/`secure`/`session`; `remove` takes
  `{ url?|domain?, name, path? }` and resolves whether anything was
  removed.

## Downloads

Downloads are observed from Gecko's profile-wide public download list, so
they are exposed as one global object — they are not per-view and not
per-session (Gecko does not attribute downloads to a view):

```js
const { downloads } = require('@newtjs/newt');

downloads.on('started', (item) => {
  console.log(item.url, item.filename, item.path);
});
downloads.on('progress', (item) => {
  console.log(item.receivedBytes, item.totalBytes, item.percent);
});
downloads.on('done', (item) => console.log('saved to', item.path));
downloads.on('failed', (item) => console.error(item.error));
downloads.on('cancelled', (item) => {});

await item.cancel();   // resolves true once Gecko has cancelled it
```

Registering the first listener lazily attaches the observer inside Gecko;
before that, downloads behave exactly as they would without Newt (default
destination, already-running downloads are reported with a `started` event
when the observer attaches). Newt only observes: it does not reroute,
rename or restart downloads, and downloads are never duplicated. There is
no pre-start `will-download` interception and no pause/resume (Gecko's
download core does not offer them), and `totalBytes`/`percent` are `null`
when Gecko does not report a size.

Newt only observes downloads that Gecko has actually registered in the
public download list (`DownloadList.add()`). A failure that happens before
that point — during the helper-app staging phase, which can also show
Gecko's native `Downloading <file>.part` alert — never creates a `Download`
object and therefore produces no `started`/`failed` event at all. Without
any listener, Gecko's default behavior is unchanged.

## Permissions

Permissions are scoped to a session: a decision stored for one session is
not visible to the default session or to another partition. Note this
isolation is provided by Newt on top of Gecko's permission store —
Gecko 161's `nsIPermissionManager` itself is profile-global (verified:
principals carrying a `userContextId` originAttribute still share the
same stored rows), so Newt partitions non-default sessions inside the
same store with suffixed keys (`geo^userContextId=<id>`), while the
default session uses Gecko's native keys.

```js
const { session } = require('@newtjs/newt');
const sess = session.fromPartition('persist:work');

await sess.permissions.get('https://example.com', 'geolocation');
// 'granted' | 'denied' | 'prompt'   ('prompt' = no decision stored)

await sess.permissions.set('https://example.com', 'geolocation', 'granted');
await sess.permissions.set('https://example.com', 'notifications', 'denied');
await sess.permissions.remove('https://example.com', 'geolocation'); // -> bool
```

Supported permission names are the Gecko permission-manager keys and their
web-facing aliases: `geo`/`geolocation` and
`desktop-notification`/`notifications`. Decisions are `'granted'`,
`'denied'` or `'prompt'` (setting `'prompt'` clears the stored decision).
Origins are URLs/origins on `http:`, `https:` or `file:` and are reduced to
their serialized origin. Anything else is rejected.

Live requests (geolocation and notifications) can be handled per session:

```js
sess.setPermissionRequestHandler(async (info) => {
  // info: { origin, permission, type, userContextId, partition }
  // permission is the Gecko key ('geo' | 'desktop-notification'),
  // type is the content-permission type ('geolocation' | 'desktop-notification').
  return await askMyUi(info.origin, info.type); // truthy/'granted'/'allow' allows
}, { timeoutMs: 30000 });
```

The handler receives only serializable data — never Gecko objects. Return
or resolve `true`, `'granted'` or `'allow'` to allow; anything else,
throwing, rejecting, or not answering within `timeoutMs` (default 30000)
denies the request. With no handler registered, requests are denied (after
any stored persistent decision has been honored). Answered requests are
settled exactly once, including when the view is destroyed meanwhile or
several requests arrive concurrently. Pass `null` to clear the handler.
Denying cancels that single request; it does not store a persistent block,
so after a notification denial the web permission state may remain
`'default'` rather than becoming `'denied'`.

Not covered in 1.0:

- **Camera/microphone** are not supported in 1.0. They go through Gecko's
  WebRTC prompt path, which is not routed through
  `Integration.contentPermission`, builds its principal without
  `originAttributes` (so per-session grants would not be honored), and
  depends on browser-package actors/UI that this chrome does not register
  (without forwarding, `getUserMedia` would pend forever). Newt therefore
  settles every media request denied via Gecko's own
  `getUserMedia:response:deny` topic (content frame script `media-deny.js`;
  nothing is granted, and `permissions.default.camera`/
  `permissions.default.microphone` are also BLOCK). Verified:
  `getUserMedia({video|audio})` rejects promptly with `NotAllowedError`.
  The same missing forwarding affects `RTCPeerConnection.createOffer()`,
  which does not resolve in 1.0 (constructors and data channels can be
  created, but offer creation pends); that is not covered here. Camera/
  microphone are not accepted by `session.permissions` either.
- **Autoplay** has no per-session prompt in this integration. It is
  governed globally by the Gecko preference `media.autoplay.default`
  (0 = allowed, 1 = blocked, 2 = blocked-all), not per session.
- Other content-permission types (WebXR, MIDI, serial, storage access…)
  delegate to Gecko's default prompts, which cancel in Newt's chrome (no
  PopupNotifications surface), i.e. they are denied unless a persistent
  decision allows them first.

## Context menus

Newt always captures right-clicks inside web content and emits `context-menu`
with an Electron-style payload; there is no default menu and no Firefox menu.
Build the menu in Node with `Menu.buildFromTemplate()`:

```js
const { Menu, clipboard } = require('@newtjs/newt');

wc.on('context-menu', (event, params) => {
  const menu = Menu.buildFromTemplate([
    { label: 'Back', enabled: wc.canGoBack(), click: () => wc.goBack() },
    { label: 'Copy selection', enabled: !!params.selectionText,
      click: () => clipboard.writeText(params.selectionText) },
    { type: 'separator' },
    { label: 'Reload', click: () => wc.reload() }
  ]);
  menu.popup({ window: win, screenX: params.screenX, screenY: params.screenY });
});
```

`ContextMenuParams` includes `x`, `y`, `screenX`, `screenY`, `menuSourceType`,
`linkURL`, `linkText`, `linkProtocol`, `pageURL`, `frameURL`, `srcURL`,
`mediaType`, `hasImageContents`, `titleText`, `altText`, `suggestedFilename`,
`referrerPolicy`, `selectionText`, `isEditable`, `formControlType`,
`frameCharset`, `mediaFlags`, `editFlags`, `frameId`, `isTopLevelFrame` and
`target`. Coordinates: `screenX/screenY` are absolute CSS pixels; do not add
view bounds when calling `popup()`.

`Menu` supports `MenuItem` types `normal`, `separator`, `checkbox`, `radio` and
`submenu`, plus `popup`, `closePopup`, `menu-will-show` and `menu-will-close`.
Options such as `role`, `accelerator` and `icon` are rejected.

## Preload and contextBridge

The app page may load a preload script that exposes a small, serializable API:

```js
// preload.js
const { contextBridge, ipcRenderer } = require('@newtjs/newt');

// Page callbacks cannot cross the contextBridge proxy; only plain values
// can. Implement subscriptions in preload as a promise-returning queue:
const queue = [];
const waiters = [];
ipcRenderer.on('view:state', (_event, state) => {
  if (waiters.length) waiters.shift()(state);
  else queue.push(state);
});
contextBridge.exposeInMainWorld('api', {
  navigate: (url) => ipcRenderer.invoke('view:navigate', url),
  nextState: () => queue.length
    ? Promise.resolve(queue.shift())
    : new Promise((resolve) => waiters.push(resolve))
});
```

The app page then consumes the stream with a loop:
`while (true) apply(await window.api.nextState());`

Only the keys explicitly exposed are visible to the page. Functions are
proxied through IPC; no Node object crosses into web content. The content of a
`WebContentsView` does not receive this API.

## IPC

`ipcMain.handle(channel, handler)` registers a handler invoked from the app
page via `ipcRenderer.invoke(channel, ...args)`; the handler receives
`(event, ...args)` with `event.sender` set to the host `BrowserWindow` and
answers by returning a value. `ipcRenderer.on/once` subscribe to messages
sent from Node with `BrowserWindow.sendToRenderer(channel, ...args)`;
listeners receive `(event, ...args)` with `event.sender === 'main'`.
`removeListener()`/`off()` unsubscribe a previously registered listener.
There is no fire-and-forget renderer→Node channel: use `invoke`/`handle`
for requests, and `sendToRenderer` for notifications.

The transport is a Unix-domain socket with newline-delimited JSON and token
authentication. Text is UTF-8 end-to-end.

## app

`whenReady()`, `quit()`, `getPath(name)`, `getVersion()`, `getName()` and
`userAgentFallback`. Events: `before-quit` (emitted once by `quit()`),
`ready-to-show`, `closed`, `window-all-closed`.

`getPath('userData')` returns `~/.newt/<app directory name>` (the basename
of the application directory). `quit()` is idempotent:
the launcher closes Gecko first and then terminates Node, so no orphan
processes are left behind whether it is called before or after creating a
window.

## Optional integrations

`clipboard` (`readText`, `writeText`), `shell` (`openExternal`, `openPath`)
and `dialog` (`showOpenDialog`, `showSaveDialog`) are convenience modules.
`dialog` currently uses `zenity` on Linux and honours `title`,
`defaultPath`, `filters` and the `multiSelections` open property; `shell`
uses `xdg-open`. Windows/macOS backends are pending.

## What Newt does not provide

Tabs, address bars, bookmarks, persistent history, autocomplete, download
lists, permission dialogs, content blockers, sync and browser-window styling
are application responsibilities.

## Platform status

Gecko itself is cross-platform. Newt's current launcher and IPC use POSIX
facilities (`AF_UNIX`, `xdg-open`, `zenity`, `xclip`/`wl-copy`), so Windows and
macOS backends are pending. The XUL context menu is Gecko-rendered (GTK-themed
on Linux) and is not guaranteed to match Electron's menus visually.
