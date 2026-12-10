# Newt.js 0.2.0 — Native web content guide

Newt.js 0.2.0 adds first-class support for real, remote web content:

- `win.loadURL('https://…')` now renders live sites (CSS, images and
  JavaScript) instead of a blank window.
- A new `<newt-webview>` custom element embeds a real Gecko
  `<browser type="content" maychangeremoteness="true">` inside an app page.
- The sandboxed `preload.js` bridge is injected into externally loaded
  documents through a content-process frame script.
- `resource://newt-app/` documents can reference `http://` and `https://`
  stylesheets, images and `fetch()` endpoints.

## Loading a remote site in the window

```js
const { app, BrowserWindow } = require('newt');

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 1200, height: 800 });
  win.loadURL('https://example.com');
});
```

The `preload` option keeps working with `loadURL()`:

```js
const win = new BrowserWindow({
  width: 1200,
  height: 800,
  preload: 'preload.js'
});
win.loadURL('https://example.com');
```

> Newt.js reads `package.json` (`newt.entry`) to know which app page to load
> with `loadFile()`. `loadURL()` bypasses that app page and navigates the whole
> window to the given URL.

## Embedding `<newt-webview>`

Drop the element anywhere in an app page:

```html
<!DOCTYPE html>
<html>
  <body style="margin: 0; height: 100vh">
    <newt-webview
      src="https://example.com"
      style="display: block; width: 100%; height: 100%"
    ></newt-webview>
  </body>
</html>
```

The element is upgraded automatically. The chrome bridge creates a native
browser in a privileged overlay, aligns it with the element and clips it to
the app viewport.

### Attributes

| Attribute | Description |
| --- | --- |
| `src` | URL to load. Changing it navigates the webview. |
| `hidden` | Hides the native browser (the page keeps running). |
| `style` | Normal CSS layout; the bridge reads `getBoundingClientRect()`. |

`display: none` and `hidden` both hide the native browser, which makes tabbed
interfaces straightforward: keep one `<newt-webview>` per tab and toggle
`hidden`.

### Properties

| Property | Type | Description |
| --- | --- | --- |
| `src` | `string` | Current source URL (read/write). |
| `url` | `string` | Last committed URL. |
| `title` | `string` | Current document title. |
| `canGoBack` | `boolean` | Back navigation available. |
| `canGoForward` | `boolean` | Forward navigation available. |

### Methods

| Method | Description |
| --- | --- |
| `loadURL(url)` | Navigate to `url`. |
| `goBack()` | Go back in session history. |
| `goForward()` | Go forward in session history. |
| `reload()` | Reload the current document. |
| `stop()` | Stop loading. |

### Events

| Event | When |
| --- | --- |
| `did-start-loading` | A navigation started. |
| `did-finish-load` | The document finished loading. |
| `did-navigate` | The committed URL changed. |
| `page-title-updated` | The document title changed. |

```js
const view = document.querySelector('newt-webview');

view.addEventListener('did-start-loading', () => {
  status.textContent = 'Loading…';
});

view.addEventListener('did-finish-load', () => {
  status.textContent = view.title;
});

view.addEventListener('did-navigate', () => {
  address.value = view.url;
  back.disabled = !view.canGoBack;
  forward.disabled = !view.canGoForward;
});

view.addEventListener('page-title-updated', () => {
  tabTitle.textContent = view.title;
});
```

## Tabbed browser example

```html
<div id="tabs"></div>
<div id="pages" style="position: relative; height: calc(100vh - 40px)">
  <newt-webview src="https://example.com"></newt-webview>
</div>
```

```js
function openTab(url) {
  const view = document.createElement('newt-webview');
  view.setAttribute('src', url);
  view.style.cssText =
    'display: block; width: 100%; height: 100%;';
  document.getElementById('pages').appendChild(view);
  return view;
}

function activate(view) {
  for (const item of document.querySelectorAll('newt-webview')) {
    item.hidden = item !== view;
  }
}
```

Because the bridge uses `ResizeObserver` and `MutationObserver`, changing
`hidden`, `style`, the layout or the scroll position immediately updates the
native browser geometry.

## Preload injection

For windows created with `preload`, Newt.js loads
`chrome://newt/content/frame.js` into every browser it owns. The frame script
runs in the content process with chrome privileges and rebuilds the API
exposed by `contextBridge` inside the remote document:

```js
// preload.js
const { contextBridge, ipcRenderer } = require('newt');

contextBridge.exposeInMainWorld('api', {
  ping: () => ipcRenderer.invoke('ping'),
  getInfo: () => ipcRenderer.invoke('app:info')
});
```

```js
// Inside https://example.com
await window.api.ping();
```

Preload calls are routed frame script → chrome window → Node IPC, so they work
for remote documents where `browser.contentWindow` is not accessible.

## Preferences and CSP

The default preferences in `app/defaults/preferences/prefs.js` enable remote
content processes and allow local `resource://` documents to reference remote
resources. The chrome window CSP allows `http:`/`https:` sources for images,
styles and connections; app pages keep their own CSP.

If an app page defines its own strict CSP, it must allow the `<newt-webview>`
element script injection or predefine the custom element itself.

## Security notes

- `<newt-webview>` loads content with the system principal, like an Electron
  `<webview>`. Only point it at URLs you trust.
- The preload bridge is sandboxed: `require` is limited to `newt` and only the
  explicitly exposed API is visible to the page.
- Navigation to arbitrary schemes should be validated by the app before
  calling `loadURL()`.


## `<newt-webview>` & User-Agent

`<newt-webview>` embeds an isolated webview inside your app UI:

```html
<newt-webview id="view" src="https://www.google.com" useragent="Mozilla/5.0 ..."></newt-webview>
```

### User-Agent Configuration
- **Default**: Modern Firefox User-Agent (`Mozilla/5.0 (X11; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0`).
- **Global override**: Set `"newt": { "userAgent": "..." }` in `package.json` or `NEWT_USER_AGENT` / `app.userAgentFallback`.
- **Per-view override**: Set the `useragent="..."` attribute on `<newt-webview>`.

## `WebContentsView`, `View` & `win.contentView` (Electron-compatible API)

Newt.js `v0.2.0` provides Electron's `WebContentsView` and `View` architecture in the Node.js main process:

```js
const { app, BrowserWindow, WebContentsView } = require('newt');

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 1100, height: 820, preload: 'preload.js' });
  win.loadFile('src/index.html');

  const view = new WebContentsView();
  view.setBounds({ x: 0, y: 80, width: 1100, height: 740 });
  win.contentView.addChildView(view);
  view.webContents.loadURL('https://www.google.com');

  view.webContents.on('did-finish-load', () => {
    console.log('Loaded:', view.webContents.getURL(), view.webContents.getTitle());
  });
});
```

### Supported APIs
- `View`: `setBounds({ x, y, width, height })`, `getBounds()`, `setVisible(visible)`, `addChildView(view)`, `removeChildView(view)`, `children`
- `WebContentsView`: `new WebContentsView(options?)`, `.webContents`
- `WebContents`: `loadURL(url)`, `goBack()`, `goForward()`, `reload()`, `stop()`, `getURL()`, `getTitle()`, `canGoBack()`, `canGoForward()`, `setUserAgent(ua)`, `destroy()`
- Events on `webContents`: `did-start-loading`, `did-finish-load`, `did-navigate`, `page-title-updated`
- `app.userAgentFallback` and `"newt": { "userAgent": "..." }` in `package.json`
