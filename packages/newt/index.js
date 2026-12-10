'use strict';




const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const EventEmitter = require('node:events');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');

const SOCKET = process.env.NEWT_IPC_SOCKET || '';
const WORKER_SOCKET = process.env.NEWT_IPC_WORKER_SOCKET || '';
const APP_DIR = process.env.NEWT_APP_DIR || process.cwd();
const TOKEN = process.env.NEWT_IPC_TOKEN || '';

class IpcConnection {
  constructor(socketPath, { outgoing = true } = {}) {
    this.socketPath = socketPath;
    this.outgoing = outgoing;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.buffer = '';
    this.connected = false;
    this.onRequest = null;
    this.ready = new Promise((resolve, reject) => {
      this._resolveReady = resolve;
      this._rejectReady = reject;
    });
    this._connect();
  }

  _connect() {
    if (!this.socketPath) {
      this._rejectReady(new Error('Newt IPC socket not configured'));
      return;
    }
    if (!TOKEN) {
      this._rejectReady(new Error('NEWT_IPC_TOKEN is not set'));
      return;
    }
    this.socket = net.createConnection(this.socketPath);
    this.socket.on('connect', () => {
      this.connected = true;
      this.socket.write(JSON.stringify({ auth: TOKEN }) + '\n');
      this._resolveReady();
    });
    this.socket.on('error', (err) => {
      if (!this.connected) this._rejectReady(err);
      this._rejectAll(err);
    });
    this.socket.on('close', () => {
      this.connected = false;
      this._rejectAll(new Error('Newt IPC disconnected'));
    });
    this.socket.on('data', (chunk) => this._onData(chunk));
  }

  _rejectAll(err) {
    for (const entry of this.pending.values()) entry.reject(err);
    this.pending.clear();
  }

  _onData(chunk) {
    this.buffer += chunk.toString('utf8');
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (!line.trim()) continue;

      let message;
      try {
        message = JSON.parse(line);
      } catch (e) {
        continue;
      }

      if (this.outgoing && this.pending.has(message.id) &&
          ('ok' in message)) {
        const entry = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.ok) entry.resolve(message.result);
        else entry.reject(Object.assign(new Error(message.error), {
          code: 'NEWT_IPC_ERROR'
        }));
        continue;
      }

      if (typeof message.channel === 'string' && !('ok' in message) &&
          this.listeners.has(message.channel)) {
        const listeners = this.listeners.get(message.channel);
        for (const listener of [...listeners]) {
          try { listener(message.data); } catch (e) { console.error(e); }
        }
        continue;
      }

      if (!this.outgoing && this.onRequest) {
        Promise.resolve(this.onRequest(message)).then((response) => {
          this._write(Object.assign({ id: message.id }, response));
        }).catch((error) => {
          this._write({
            id: message.id,
            ok: false,
            error: String(error && error.message ? error.message : error)
          });
        });
      }
    }
  }

  _write(message) {
    if (!this.connected) return;
    this.socket.write(JSON.stringify(message) + '\n');
  }

  request(channel, data = '') {
    if (!this.connected) {
      return this.ready.then(() => this.request(channel, data));
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this._write({
        id,
        channel,
        data: typeof data === 'string' ? data : JSON.stringify(data)
      });
    });
  }

  respond(id, ok, value) {
    this._write({
      id,
      ok,
      [ok ? 'result' : 'error']: typeof value === 'string'
        ? value
        : JSON.stringify(value)
    });
  }

  on(channel, listener) {
    if (!this.listeners.has(channel)) this.listeners.set(channel, new Set());
    this.listeners.get(channel).add(listener);
  }

  off(channel, listener) {
    if (!this.listeners.has(channel)) return;
    this.listeners.get(channel).delete(listener);
  }

  once(channel, listener) {
    const wrapped = (data) => {
      this.off(channel, wrapped);
      listener(data);
    };
    this.on(channel, wrapped);
  }

  emit(channel, data) {
    if (!this.listeners.has(channel)) return;
    for (const listener of [...this.listeners.get(channel)]) {
      try { listener(data); } catch (e) { console.error(e); }
    }
  }
}

const mainConnection = new IpcConnection(SOCKET, { outgoing: true });
const workerConnection = new IpcConnection(WORKER_SOCKET, { outgoing: false });



function readPackageJson() {
  try {
    return JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8'));
  } catch (e) {
    return {};
  }
}

const app = new EventEmitter();

Object.assign(app, {
  whenReady() {
    return Promise.all([mainConnection.ready, workerConnection.ready])
      .then(() => undefined);
  },

  quit() {
    mainConnection.request('newt:quit', '').catch(() => {});
    setTimeout(() => process.exit(0), 50);
  },

  getPath(name) {
    switch (name) {
      case 'home': return os.homedir();
      case 'temp': return os.tmpdir();
      case 'userData':
        return path.join(os.homedir(), '.newt', path.basename(APP_DIR));
      case 'appPath': return APP_DIR;
      default: throw new Error(`getPath: unknown name "${name}"`);
    }
  },

  getVersion() {
    return readPackageJson().version || '0.1.0';
  },

  getName() {
    return readPackageJson().name || path.basename(APP_DIR);
  }
});

let userAgentFallback = (readPackageJson().newt && readPackageJson().newt.userAgent) ||
  process.env.NEWT_USER_AGENT || '';

Object.defineProperty(app, 'userAgentFallback', {
  get() { return userAgentFallback; },
  set(value) {
    userAgentFallback = String(value || '');
    mainConnection.request('newt:windowAction', JSON.stringify({
      action: 'app:setUserAgentFallback',
      userAgent: userAgentFallback
    })).catch(() => {});
  },
  enumerable: true,
  configurable: true
});

if (userAgentFallback) {
  mainConnection.ready.then(() => {
    return mainConnection.request('newt:windowAction', JSON.stringify({
      action: 'app:setUserAgentFallback',
      userAgent: userAgentFallback
    }));
  }).catch(() => {});
}

workerConnection.on('newt:appEvent', (data) => {
  app.emit(decodePayload(data));
});

workerConnection.on('newt:rendererEvent', (raw) => {
  const payload = decodePayload(raw);
  if (!payload || typeof payload !== 'object') return;
  mainConnection.emit(payload.channel, encodePayload(payload.args || []));
});



let nextViewId = 1;
let nextViewActionId = 1;
const webContentsViews = new Map();
const pendingViewActions = new Map();
const timedOutViewActions = new Map();
const VIEW_ACTION_TIMEOUT_MS = 15000;
const LATE_VIEW_ACTION_TTL_MS = 120000;

function makeViewActionError(message, code = 'NEWT_VIEW_ACTION_ERROR') {
  const error = new Error(String(message || 'WebContentsView action failed'));
  error.code = code;
  return error;
}

function finalizeDestroyedView(viewId, view) {
  if (view) {
    view._state = 'destroyed';
    view._created = false;
    view._uncertain = false;
    view._detached = false;
    if (view._parent) {
      const childIndex = view._parent.children.indexOf(view);
      if (childIndex >= 0) view._parent.children.splice(childIndex, 1);
      view._parent = null;
    }
  }
  webContentsViews.delete(Number(viewId));
}

function handleLateViewActionResult(expired, response) {
  const view = expired.view || webContentsViews.get(Number(expired.viewId));
  if (!response || response.ok !== true) return;

  if (expired.action === 'view:create') {
    // A create that completed after its caller timed out must not leave an
    // unowned native browser behind. An explicit destroy already queued by
    // the application takes precedence and will perform the same cleanup.
    if (view && view._destroyPromise) return;
    if (view) view._state = 'destroying';
    sendViewAction('view:destroy', { id: Number(expired.viewId) })
      .then(() => finalizeDestroyedView(expired.viewId, view))
      .catch((error) => {
        if (view) view._state = 'failed';
        console.error('[newt] late WebContentsView cleanup failed:', error);
      });
    return;
  }

  if (expired.action === 'view:destroy') {
    finalizeDestroyedView(expired.viewId, view);
    return;
  }

  // A late successful non-lifecycle operation resolves an indeterminate
  // operation state when the native view is still known to exist.
  if (view && view._created && view._state === 'failed') {
    view._state = 'created';
    view._uncertain = false;
  }
}

function receiveViewActionResult(raw) {
  let response;
  try {
    response = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
  } catch (error) {
    throw new Error('Invalid newt:viewActionResult payload: ' + error.message);
  }

  if (!response || typeof response !== 'object' ||
      typeof response.actionId !== 'string' || !response.actionId) {
    throw new Error('newt:viewActionResult is missing actionId');
  }

  const pending = pendingViewActions.get(response.actionId);
  if (pending) {
    clearTimeout(pending.timer);
    pendingViewActions.delete(response.actionId);
    if (response.ok === true) {
      pending.resolve(response.result === undefined ? true : response.result);
    } else {
      pending.reject(makeViewActionError(
        response.error || (pending.action + ' failed in Gecko'),
        'NEWT_VIEW_ACTION_FAILED'
      ));
    }
    return;
  }

  const expired = timedOutViewActions.get(response.actionId);
  if (expired) {
    clearTimeout(expired.cleanupTimer);
    timedOutViewActions.delete(response.actionId);
    handleLateViewActionResult(expired, response);
  }
}

function sendViewAction(action, payload = {}) {
  const actionId = String(process.pid) + '-' + String(nextViewActionId++);
  const expiresAt = Date.now() + VIEW_ACTION_TIMEOUT_MS;
  const viewId = Number(payload.id);
  const view = Number.isSafeInteger(viewId) ? webContentsViews.get(viewId) : null;
  const message = Object.assign({}, payload, {
    action,
    actionId,
    expiresAt
  });

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const pending = pendingViewActions.get(actionId);
      if (!pending) return;
      pendingViewActions.delete(actionId);

      const cleanupTimer = setTimeout(() => {
        timedOutViewActions.delete(actionId);
      }, LATE_VIEW_ACTION_TTL_MS);
      if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

      timedOutViewActions.set(actionId, {
        action,
        viewId,
        view,
        cleanupTimer
      });

      if (view) {
        view._uncertain = true;
        if (action === 'view:create' || action === 'view:destroy' || view._created) {
          view._state = 'failed';
        }
      }

      reject(makeViewActionError(
        action + ' timed out after ' + VIEW_ACTION_TIMEOUT_MS + ' ms',
        'NEWT_VIEW_ACTION_TIMEOUT'
      ));
    }, VIEW_ACTION_TIMEOUT_MS);

    pendingViewActions.set(actionId, {
      action,
      viewId,
      view,
      timer,
      resolve,
      reject
    });

    // This acknowledgement means only that C++ accepted the action into its
    // queue. The promise is resolved exclusively by newt:viewActionResult.
    mainConnection.request('newt:windowAction', JSON.stringify(message))
      .catch((error) => {
        const pending = pendingViewActions.get(actionId);
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingViewActions.delete(actionId);
        reject(error);
      });
  });
}

class WebContents extends EventEmitter {
  constructor(viewId = null) {
    super();
    this._viewId = viewId;
    this._url = '';
    this._title = '';
    this._canGoBack = false;
    this._canGoForward = false;
    this._userAgent = '';
    this._pendingUrl = '';
  }

  send(channel, ...args) {
    return mainConnection.request('newt:sendToRenderer',
                                  encodePayload({ channel, args }));
  }

  loadURL(url) {
    const nextUrl = String(url);
    if (this._viewId === null) {
      this._url = nextUrl;
      return mainConnection.request('newt:window', JSON.stringify({ entry: '', url: nextUrl }));
    }

    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') {
      this._pendingUrl = nextUrl;
      return Promise.resolve();
    }

    return view._performAction('view:loadURL', { url: nextUrl }).then((result) => {
      this._url = nextUrl;
      return result;
    });
  }

  goBack() {
    if (this._viewId === null) return Promise.resolve(false);
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve(false);
    return view._performAction('view:goBack');
  }

  goForward() {
    if (this._viewId === null) return Promise.resolve(false);
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve(false);
    return view._performAction('view:goForward');
  }

  reload() {
    if (this._viewId === null) return Promise.resolve(false);
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve(false);
    return view._performAction('view:reload');
  }

  stop() {
    if (this._viewId === null) return Promise.resolve(false);
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve(false);
    return view._performAction('view:stop');
  }

  getURL() { return this._url; }
  getTitle() { return this._title; }
  canGoBack() { return this._canGoBack; }
  canGoForward() { return this._canGoForward; }

  setUserAgent(userAgent) {
    this._userAgent = String(userAgent || '');
    if (this._viewId === null) {
      app.userAgentFallback = this._userAgent;
      return Promise.resolve();
    }

    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve();
    return view._performAction('view:setUserAgent', { userAgent: this._userAgent });
  }

  destroy() {
    if (this._viewId === null) return Promise.resolve(false);
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.resolve(false);
    return view._destroy();
  }
}

class View extends EventEmitter {
  constructor() {
    super();
    this.children = [];
    this._bounds = { x: 0, y: 0, width: 0, height: 0 };
    this._visible = true;
    this._parent = null;
  }

  setBounds(bounds = {}) {
    this._bounds = {
      x: Math.round(Number(bounds.x) || 0),
      y: Math.round(Number(bounds.y) || 0),
      width: Math.max(0, Math.round(Number(bounds.width) || 0)),
      height: Math.max(0, Math.round(Number(bounds.height) || 0))
    };
    if (this._viewId && this._state !== 'new') {
      return this._performAction('view:setBounds', { bounds: this._bounds });
    }
    return Promise.resolve();
  }

  getBounds() {
    return { ...this._bounds };
  }

  setVisible(visible) {
    this._visible = !!visible;
    if (this._viewId && this._state !== 'new') {
      return this._performAction('view:setVisible', { visible: this._visible });
    }
    return Promise.resolve();
  }

  addChildView(view) {
    if (!view || !(view instanceof View)) return Promise.resolve(false);
    if (view._parent && view._parent !== this) {
      view._parent.removeChildView(view);
    }
    if (!this.children.includes(view)) this.children.push(view);
    view._parent = this;

    if (typeof view._ensureCreated === 'function') {
      const restoreVisibility = view._detached === true;
      view._detached = false;
      const operation = view._ensureCreated().then(async () => {
        const initialNavigation = view._initialNavigationPromise;
        if (initialNavigation) {
          try {
            await initialNavigation;
          } finally {
            if (view._initialNavigationPromise === initialNavigation) {
              view._initialNavigationPromise = null;
            }
          }
        }

        if (view._state !== 'created') {
          throw new Error('WebContentsView is not available after attach (state: ' + view._state + ')');
        }

        // A reattached child is shown according to its retained visibility.
        // Initial creation already applies visibility in view:create.
        if (restoreVisibility) {
          return view._performAction('view:setVisible', { visible: view._visible });
        }
        return true;
      }).catch((error) => {
        // Roll back only when the view entered a terminal lifecycle state.
        if (view._state === 'destroying' || view._state === 'destroyed') {
          const index = this.children.indexOf(view);
          if (index !== -1) this.children.splice(index, 1);
          if (view._parent === this) view._parent = null;
          view._detached = true;
        }
        throw error;
      });
      operation.catch((error) => {
        console.error('[newt] WebContentsView attach/initial navigation failed:', error);
      });
      return operation;
    }
    return Promise.resolve(true);
  }

  removeChildView(view) {
    const idx = this.children.indexOf(view);
    if (idx < 0) return Promise.resolve(false);
    this.children.splice(idx, 1);
    view._parent = null;
    if (view._viewId && view._state !== 'destroyed' &&
        typeof view._performAction === 'function') {
      // Detaching hides the native browser but does not destroy it. Preserve
      // _visible so reattaching restores the requested visibility.
      view._detached = true;
      if (view._state === 'new') return Promise.resolve(true);
      return view._performAction('view:setVisible', { visible: false });
    }
    return Promise.resolve(true);
  }
}

class WebContentsView extends View {
  constructor(options = {}) {
    super();
    this._options = options;
    this._viewId = nextViewId++;
    this._state = 'new';
    this._created = false;
    this._uncertain = false;
    this._detached = false;
    this._creationError = null;
    this._creationPromise = null;
    this._initialNavigationPromise = null;
    this._destroyPromise = null;
    this._operationQueue = Promise.resolve();
    this.webContents = new WebContents(this._viewId);
    webContentsViews.set(this._viewId, this);
  }

  _ensureCreated() {
    if (this._state === 'created') return Promise.resolve(this);
    if (this._state === 'creating') return this._creationPromise;
    if (this._state === 'destroying' || this._state === 'destroyed') {
      return Promise.reject(new Error('WebContentsView is being or has been destroyed'));
    }
    if (this._state === 'failed') {
      return Promise.reject(this._creationError || new Error('WebContentsView is in a failed state'));
    }

    this._state = 'creating';
    const userAgent = this.webContents._userAgent || userAgentFallback || '';
    const creation = sendViewAction('view:create', {
      id: this._viewId,
      bounds: this._bounds,
      visible: this._visible,
      userAgent
    }).then((result) => {
      if (result !== true) {
        throw makeViewActionError(
          'Gecko did not confirm creation of WebContentsView ' + this._viewId,
          'NEWT_VIEW_CREATE_FAILED'
        );
      }

      this._created = true;
      this._creationError = null;
      if (this._state !== 'destroying') this._state = 'created';
      return this;
    }).catch((error) => {
      this._created = false;
      this._creationError = error;
      if (this._state !== 'destroying') this._state = 'failed';
      throw error;
    });

    this._creationPromise = creation;
    this._operationQueue = creation.catch(() => {});

    // Keep initial navigation separate from creation: a rejected URL must not
    // make an already-created native browser look as though creation failed.
    const pendingUrl = this.webContents._pendingUrl;
    this.webContents._pendingUrl = '';
    this._initialNavigationPromise = null;
    if (pendingUrl) {
      const pendingNavigation = creation.then(() => {
        if (this._state !== 'created') return false;
        return this._enqueueAction('view:loadURL', { url: pendingUrl });
      }).then((result) => {
        if (result === true) this.webContents._url = pendingUrl;
        return result;
      });

      this._initialNavigationPromise = pendingNavigation;
      // addChildView observes the original promise; this handler prevents an
      // unhandled rejection if creation itself fails before that continuation.
      pendingNavigation.catch(() => {});
    }

    return creation;
  }

  _enqueueAction(action, payload = {}) {
    const operation = this._operationQueue.then(() => sendViewAction(action,
      Object.assign({ id: this._viewId }, payload)));
    const tracked = operation.catch((error) => {
      if (error && error.code === 'NEWT_VIEW_ACTION_TIMEOUT') {
        this._uncertain = true;
        this._state = 'failed';
      }
      throw error;
    });
    this._operationQueue = tracked.catch(() => {});
    return tracked;
  }

  _performAction(action, payload = {}) {
    if (this._state === 'new') {
      return Promise.reject(new Error('WebContentsView has not been attached to a parent View'));
    }
    if (this._state === 'failed') {
      return Promise.reject(this._creationError || new Error('WebContentsView is in an indeterminate state'));
    }
    if (this._state === 'destroying' || this._state === 'destroyed') {
      return Promise.reject(new Error('WebContentsView is being or has been destroyed'));
    }
    return this._ensureCreated().then(() => {
      if (this._state !== 'created') {
        throw new Error('WebContentsView is not available (state: ' + this._state + ')');
      }
      return this._enqueueAction(action, payload);
    });
  }

  _destroy() {
    if (this._destroyPromise) return this._destroyPromise;
    if (this._state === 'destroyed') return Promise.resolve(false);

    if (this._state === 'new') {
      this._state = 'destroyed';
      webContentsViews.delete(this._viewId);
      return Promise.resolve(true);
    }

    this._state = 'destroying';
    const previousOperations = this._operationQueue || Promise.resolve();
    const destruction = Promise.resolve(previousOperations)
      .then(() => sendViewAction('view:destroy', { id: this._viewId }))
      .then((result) => {
        finalizeDestroyedView(this._viewId, this);
        return result === undefined ? true : result;
      })
      .catch((error) => {
        this._state = 'failed';
        this._uncertain = true;
        this._destroyPromise = null;
        throw error;
      });

    this._destroyPromise = destruction;
    this._operationQueue = destruction.catch(() => {});
    return destruction;
  }
}

class BrowserWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.webContents = new WebContents();
    this.contentView = new View();
    if (options.preload) {
      loadPreload(path.resolve(APP_DIR, options.preload)).catch((error) => {
        console.error('[newt] preload error:', error);
      });
    }
  }

  _windowRequest(extra) {
    const options = this.options;
    const config = {
      title: options.title || app.getName(),
      width: String(options.width || 1024),
      height: String(options.height || 768),
      frame: options.frame === false ? 'false' : 'true',
      icon: options.icon ? path.resolve(APP_DIR, options.icon) : '',
      preload: options.preload ? path.resolve(APP_DIR, options.preload) : '',
      ...extra
    };
    return mainConnection.request('newt:window', JSON.stringify(config));
  }

  loadFile(relativePath) {
    return this._windowRequest({ entry: relativePath, url: '' });
  }

  loadURL(url) {
    return this._windowRequest({ entry: '', url });
  }

  setTitle(title) {
    return this._windowAction('setTitle', String(title));
  }

  minimize() { return this._windowAction('minimize', ''); }
  maximize() { return this._windowAction('maximize', ''); }
  close() { return this._windowAction('close', ''); }

  _windowAction(action, value) {
    return mainConnection.request('newt:windowAction',
                                  JSON.stringify({ action, value }));
  }
}



const ipcHandlers = new Map();

const ipcMain = {
  handle(channel, handler) {
    ipcHandlers.set(channel, handler);
  },
  removeHandler(channel) {
    ipcHandlers.delete(channel);
  },
  on(channel, handler) {
    ipcHandlers.set(channel, handler);
  }
};

const PAYLOAD_TAG = '__newtPayload__';
const BYTES_TAG = '__newtBytes__';

function encodeValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' ||
      typeof value === 'boolean') {
    return value;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const result = {};
    result[BYTES_TAG] = Buffer.from(value).toString('base64');
    return result;
  }
  if (Array.isArray(value)) return value.map(encodeValue);
  if (typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value)) result[key] = encodeValue(value[key]);
    return result;
  }
  return String(value);
}

function decodeValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) &&
      typeof value[BYTES_TAG] === 'string') {
    return Uint8Array.from(Buffer.from(value[BYTES_TAG], 'base64'));
  }
  if (Array.isArray(value)) return value.map(decodeValue);
  if (value && typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value)) result[key] = decodeValue(value[key]);
    return result;
  }
  return value;
}

function encodePayload(value) {
  const result = {};
  result[PAYLOAD_TAG] = true;
  result.value = encodeValue(value);
  return JSON.stringify(result);
}

function decodePayload(raw) {
  if (typeof raw !== 'string') return raw;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && parsed[PAYLOAD_TAG]) return decodeValue(parsed.value);
  } catch (e) {
    return raw;
  }
  return raw;
}

function decodeArgs(raw) {
  if (!raw) return [];
  const decoded = decodePayload(raw);
  return Array.isArray(decoded) ? decoded : [decoded];
}



const preloadFunctions = new Map();
const exposedApi = {};
let nextFunctionId = 1;

const contextBridge = {
  exposeInMainWorld(apiKey, apiObject) {
    exposedApi[apiKey] = serializeApi(apiObject);
  }
};

const ipcRenderer = {
  invoke(channel, ...args) {
    const data = args.length === 1 && typeof args[0] === 'string'
      ? args[0]
      : encodePayload(args.length === 1 ? args[0] : args);
    return mainConnection.request(channel, data).then(decodePayload);
  },
  on(channel, listener) {
    mainConnection.on(channel, (data) => {
      const decoded = decodePayload(data);
      if (Array.isArray(decoded)) listener(...decoded);
      else listener(decoded);
    });
  },
  once(channel, listener) {
    mainConnection.once(channel, (data) => {
      const decoded = decodePayload(data);
      if (Array.isArray(decoded)) listener(...decoded);
      else listener(decoded);
    });
  }
};

function serializeApi(value) {
  if (typeof value === 'function') {
    const id = nextFunctionId++;
    preloadFunctions.set(id, value);
    return { __newtFn: id };
  }
  if (Array.isArray(value)) return value.map(serializeApi);
  if (value && typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value)) result[key] = serializeApi(value[key]);
    return result;
  }
  return value;
}

async function loadPreload(preloadPath) {
  const source = await fs.promises.readFile(preloadPath, 'utf8');
  for (const key of Object.keys(exposedApi)) delete exposedApi[key];

  const safeProcess = Object.freeze({
    platform: process.platform,
    arch: process.arch,
    type: 'renderer',
    versions: Object.freeze({
      node: process.versions.node,
      newt: app.getVersion()
    })
  });

  const sandbox = {
    process: safeProcess,
    require: (id) => {
      if (id === 'newt') return { contextBridge, ipcRenderer };
      throw new Error('require is limited to "newt" in preload');
    },
    console: {
      log: (...args) => console.log(...args),
      warn: (...args) => console.warn(...args),
      error: (...args) => console.error(...args)
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    ipcRenderer,
    contextBridge
  };
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: preloadPath });

  await mainConnection.request('newt:expose', JSON.stringify(exposedApi));
}

workerConnection.onRequest = async function (message) {
  const { id, channel, data } = message;
  try {
    if (channel === 'newt:viewActionResult') {
      receiveViewActionResult(data);
      return { ok: true, result: 'ok' };
    }

    if (channel === 'newt:viewEvent') {
      let ev;
      try { ev = JSON.parse(data || '{}'); } catch (e) { ev = {}; }
      const view = webContentsViews.get(Number(ev.id));
      if (view && view.webContents) {
        const wc = view.webContents;
        if (typeof ev.url === 'string') wc._url = ev.url;
        if (typeof ev.title === 'string') wc._title = ev.title;
        if (typeof ev.canGoBack === 'boolean') wc._canGoBack = ev.canGoBack;
        if (typeof ev.canGoForward === 'boolean') wc._canGoForward = ev.canGoForward;
        if (ev.event === 'did-start-loading') wc.emit('did-start-loading');
        else if (ev.event === 'did-finish-load') wc.emit('did-finish-load');
        else if (ev.event === 'did-navigate') wc.emit('did-navigate', {}, wc._url);
        else if (ev.event === 'page-title-updated') wc.emit('page-title-updated', {}, wc._title);
      }
      return { ok: true, result: 'ok' };
    }

    if (channel === 'newt:preloadCall') {
      let call;
      try { call = JSON.parse(data || '[]'); } catch (e) { call = []; }
      const fn = preloadFunctions.get(Number(call[0]));
      if (!fn) throw new Error(`Unknown preload function: ${call[0]}`);
      const args = decodeArgs(call[1]);
      const result = await fn(...args);
      return { ok: true, result: encodePayload(result) };
    }

    const handler = ipcHandlers.get(channel);
    if (!handler) throw new Error(`No ipcMain handler for "${channel}"`);
    const event = { sender: null, reply: (channelName, value) => {
      mainConnection.request(channelName, encodePayload(value)).catch(() => {});
    } };
    const result = await handler(event, ...decodeArgs(data));
    return { ok: true, result: encodePayload(result) };
  } catch (error) {
    return {
      ok: false,
      error: String(error && error.message ? error.message : error)
    };
  }
};

const shell = {
  openExternal(url) {
    return mainConnection.request('shell:openExternal', String(url));
  },
  openPath(targetPath) {
    return mainConnection.request('shell:openPath', String(targetPath));
  }
};

const dialog = {
  async showOpenDialog(options = {}) {
    const result = await mainConnection.request('dialog:openFile', '');
    void options;
    if (!result) return { canceled: true, filePaths: [] };
    return { canceled: false, filePaths: [result], filePath: result };
  },

  async showSaveDialog(options = {}) {
    const result = await mainConnection.request('dialog:saveFile', '');
    void options;
    if (!result) return { canceled: true, filePath: '' };
    return { canceled: false, filePath: result, filePaths: [result] };
  }
};

function runClipboard(command, args, input) {
  const options = {
    input,
    encoding: 'utf8',
    stdio: input === undefined ? ['ignore', 'pipe', 'pipe']
                               : ['pipe', 'ignore', 'ignore']
  };
  const result = spawnSync(command, args, options);
  if (result.error || result.status !== 0) return null;
  return typeof result.stdout === 'string'
    ? result.stdout.replace(/\r?\n$/, '')
    : result.stdout;
}

const clipboard = {
  readText() {
    if (process.env.WAYLAND_DISPLAY) {
      return runClipboard('wl-paste', []) || '';
    }
    return runClipboard('xclip', ['-selection', 'clipboard', '-o']) || '';
  },

  writeText(text) {
    const value = String(text);
    if (process.env.WAYLAND_DISPLAY) {
      return runClipboard('wl-copy', [], value) !== null;
    }
    return runClipboard('xclip', ['-selection', 'clipboard'], value) !== null;
  }
};

module.exports = {
  app,
  BrowserWindow,
  View,
  WebContentsView,
  WebContents,
  ipcMain,
  ipcRenderer,
  contextBridge,
  shell,
  dialog,
  clipboard
};
