'use strict';




const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const EventEmitter = require('node:events');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const { StringDecoder } = require('node:string_decoder');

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
    this._decoder = new StringDecoder('utf8');
    this._decoderEnded = false;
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
    this._resetInputState();
    this.socket = net.createConnection(this.socketPath);
    this.socket.on('connect', () => {
      this.connected = true;
      this._resetInputState();
      this.socket.write(JSON.stringify({ auth: TOKEN }) + '\n');
      this._resolveReady();
    });
    this.socket.on('error', (err) => {
      if (!this.connected) this._rejectReady(err);
      this._rejectAll(err);
    });
    this.socket.on('end', () => this._finishInput());
    this.socket.on('close', () => {
      this._finishInput();
      this.connected = false;
      this._rejectAll(new Error('Newt IPC disconnected'));
    });
    this.socket.on('data', (chunk) => this._onData(chunk));
  }

  _rejectAll(err) {
    for (const entry of this.pending.values()) entry.reject(err);
    this.pending.clear();
  }

  _resetInputState() {
    this.buffer = '';
    this._decoder = new StringDecoder('utf8');
    this._decoderEnded = false;
  }




  _finishInput() {
    if (this._decoderEnded) return;
    this._decoderEnded = true;
    try { this.buffer += this._decoder.end(); } catch (e) {}
    this._drainLines(true);
    this._resetInputState();
  }

  _onData(chunk) {


    this.buffer += this._decoder.write(chunk);
    this._drainLines(false);
  }

  _drainLines(flushLast) {
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim()) this._handleLine(line);
    }
    if (flushLast && this.buffer.trim()) {
      const line = this.buffer;
      this.buffer = '';
      this._handleLine(line);
    }
  }

  _handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch (e) {
      return;
    }

    if (this.outgoing && this.pending.has(message.id) &&
        ('ok' in message)) {
      const entry = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.ok) entry.resolve(message.result);
      else entry.reject(Object.assign(new Error(message.error), {
        code: 'NEWT_IPC_ERROR'
      }));
      return;
    }

    if (typeof message.channel === 'string' && !('ok' in message) &&
        this.listeners.has(message.channel)) {
      const listeners = this.listeners.get(message.channel);
      for (const listener of [...listeners]) {
        try { listener(message.data); } catch (e) { console.error(e); }
      }
      return;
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

let appQuitting = false;

const app = new EventEmitter();

Object.assign(app, {
  whenReady() {
    return Promise.all([mainConnection.ready, workerConnection.ready])
      .then(() => undefined);
  },

  quit() {
    if (appQuitting) return;
    appQuitting = true;
    try { app.emit('before-quit'); } catch (e) { console.error(e); }
    mainConnection.request('newt:quit', '').catch(() => {});





    setTimeout(() => process.exit(0), 15000);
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
    return readPackageJson().version || '1.0.0';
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
  const name = decodePayload(data);


  if (name === 'closed' && activeBrowserWindow) activeBrowserWindow._emitClosedOnce();
  app.emit(name);
});

workerConnection.on('newt:rendererEvent', (raw) => {
  const payload = decodePayload(raw);
  if (!payload || typeof payload !== 'object') return;
  mainConnection.emit(payload.channel, encodePayload(payload.args || []));
});





const MENU_TYPES = ['normal', 'separator', 'checkbox', 'radio', 'submenu'];
const MENU_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const MENU_ROUTING_RE = /^[A-Za-z0-9_.:-]{1,96}$/;
const MENU_UNSUPPORTED = [
  'role', 'accelerator', 'registerAccelerator', 'icon', 'sublabel',
  'toolTip', 'toolTipPosition', 'action'
];
const CONTEXT_STRING_FIELDS = [
  'linkURL', 'linkText', 'linkProtocol', 'pageURL', 'frameURL', 'srcURL',
  'titleText', 'altText', 'suggestedFilename', 'referrerPolicy', 'frameCharset'
];
const CONTEXT_NUMBER_FIELDS = ['x', 'y', 'screenX', 'screenY', 'frameId'];
const CONTEXT_CHOICES = {
  menuSourceType: ['none', 'mouse', 'keyboard', 'touch', 'pen'],
  mediaType: ['none', 'image', 'audio', 'video', 'canvas']
};
const CONTEXT_FLAG_FIELDS = {
  editFlags: ['canUndo', 'canRedo', 'canCut', 'canCopy', 'canPaste', 'canDelete', 'canSelectAll'],
  mediaFlags: ['inError', 'isPaused', 'isMuted', 'isLooping']
};

const openMenus = new Map();
let nextMenuId = 1;
let nextRoutingId = 1;

function menuString(value, max) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (text.length > max) text = text.slice(0, max);
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function menuNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function menuChoice(choices, value, fallback) {
  const text = typeof value === 'string' ? value : '';
  return choices.indexOf(text) >= 0 ? text : fallback;
}

function menuFlags(names, raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const flags = {};
  names.forEach((name) => { flags[name] = !!source[name]; });
  return flags;
}



function sanitizeContextParams(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const params = {
    x: menuNumber(source.x, 0),
    y: menuNumber(source.y, 0),
    screenX: menuNumber(source.screenX, 0),
    screenY: menuNumber(source.screenY, 0),
    menuSourceType: menuChoice(CONTEXT_CHOICES.menuSourceType, source.menuSourceType, 'none'),
    linkURL: '', linkText: '', linkProtocol: '', pageURL: '', frameURL: '',
    srcURL: '', titleText: '', altText: '', suggestedFilename: '', referrerPolicy: '',
    selectionText: menuString(source.selectionText, 64 * 1024),
    mediaType: menuChoice(CONTEXT_CHOICES.mediaType, source.mediaType, 'none'),
    hasImageContents: !!source.hasImageContents,
    isEditable: !!source.isEditable,
    spellcheckEnabled: !!source.spellcheckEnabled,
    formControlType: menuString(source.formControlType, 64) || 'none',
    editFlags: menuFlags(CONTEXT_FLAG_FIELDS.editFlags, source.editFlags),
    mediaFlags: menuFlags(CONTEXT_FLAG_FIELDS.mediaFlags, source.mediaFlags),
    frameCharset: menuString(source.frameCharset, 64),
    frameId: menuNumber(source.frameId, 0),
    isTopLevelFrame: !!source.isTopLevelFrame,
    target: null
  };
  CONTEXT_STRING_FIELDS.forEach((name) => {
    params[name] = menuString(source[name], 4096);
  });
  const target = source.target && typeof source.target === 'object' ? source.target : null;
  if (target && target.kind === 'view') {
    params.target = { kind: 'view', viewId: menuNumber(target.viewId, 0) };
  }
  return params;
}

class MenuItem {
  constructor(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('MenuItem options must be an object');
    }
    const unsupported = MENU_UNSUPPORTED.filter((key) => Object.prototype.hasOwnProperty.call(options, key));
    if (unsupported.length) {
      throw new Error(`MenuItem option(s) not supported in this version: ${unsupported.join(', ')}`);
    }
    const type = menuChoice(MENU_TYPES, options.type, 'normal');
    if (options.id !== undefined && options.id !== null &&
        (typeof options.id !== 'string' || !MENU_ID_RE.test(options.id))) {
      throw new TypeError('MenuItem.id must be 1-64 characters: A-Z a-z 0-9 _ . : -');
    }
    this.id = typeof options.id === 'string' ? options.id : null;
    this.label = menuString(options.label, 1024);
    this.type = type;
    this.enabled = options.enabled !== false;
    this.visible = options.visible !== false;
    this.checked = !!options.checked;
    this.click = typeof options.click === 'function' ? options.click : null;
    this.submenu = null;
    this._routingId = null;

    if (options.submenu !== undefined && options.submenu !== null) {
      if (options.submenu instanceof Menu) {
        this.submenu = options.submenu;
      } else if (Array.isArray(options.submenu)) {
        this.submenu = Menu.buildFromTemplate(options.submenu);
      } else {
        throw new TypeError('MenuItem.submenu must be a Menu or an array of item options');
      }
    }
  }

  _serialize(registry, depth) {
    if (depth > 4) throw new Error('Menu nesting is limited to 4 levels');
    this._routingId = 'i' + (nextRoutingId++);
    const item = {
      id: this.id,
      label: this.label,
      type: this.type,
      enabled: this.enabled,
      visible: this.visible,
      checked: this.checked,
      routingId: this._routingId
    };
    if (registry) registry.set(this._routingId, this);
    if (this.submenu) item.submenu = this.submenu._serializeItems(registry, depth + 1);
    return item;
  }
}

class Menu extends EventEmitter {
  constructor() {
    super();
    this.items = [];
    this._openMenuId = null;
  }

  static buildFromTemplate(template) {
    if (!Array.isArray(template)) throw new TypeError('Menu template must be an array');
    const menu = new Menu();
    const ids = new Set();
    template.forEach((spec) => {
      const item = spec instanceof MenuItem ? spec : new MenuItem(spec);
      if (item.id) {
        if (ids.has(item.id)) throw new Error(`Duplicate MenuItem id: ${item.id}`);
        ids.add(item.id);
      }
      menu.append(item);
    });
    return menu;
  }

  append(item) {
    if (!(item instanceof MenuItem)) throw new TypeError('Menu.append expects a MenuItem');
    this.items.push(item);
    return this;
  }

  insert(position, item) {
    if (!(item instanceof MenuItem)) throw new TypeError('Menu.insert expects a MenuItem');
    const index = Math.max(0, Math.min(this.items.length, Math.trunc(Number(position) || 0)));
    this.items.splice(index, 0, item);
    return this;
  }

  remove(item) {
    const index = this.items.indexOf(item);
    if (index >= 0) this.items.splice(index, 1);
    return this;
  }

  getMenuItemById(id) {
    const target = String(id || '');
    function find(items) {
      for (const item of items) {
        if (item.id === target) return item;
        if (item.submenu) {
          const found = find(item.submenu.items);
          if (found) return found;
        }
      }
      return null;
    }
    return find(this.items);
  }

  _serializeItems(registry, depth) {
    if (!Array.isArray(this.items) || this.items.length > 100) {
      throw new Error('A menu can contain at most 100 items');
    }
    return this.items.map((item) => item._serialize(registry, depth || 0));
  }

  popup(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('Menu.popup options must be an object');
    }
    const unsupported = ['callback', 'positioningItem', 'sourceType'].filter(
      (key) => Object.prototype.hasOwnProperty.call(options, key)
    );
    if (unsupported.length) {
      throw new Error(`Menu.popup option(s) not supported in this version: ${unsupported.join(', ')}`);
    }

    const menuId = `menu-${process.pid}-${nextMenuId++}`;
    const registry = new Map();
    const payload = {
      action: 'menu:popup',
      menuId: menuId,
      items: this._serializeItems(registry, 0)
    };
    if (Number.isFinite(options.screenX)) payload.screenX = Number(options.screenX);
    if (Number.isFinite(options.screenY)) payload.screenY = Number(options.screenY);
    if (Number.isFinite(options.x)) payload.x = Number(options.x);
    if (Number.isFinite(options.y)) payload.y = Number(options.y);

    const state = {
      menuId: menuId,
      menu: this,
      registry: registry,
      window: options.window || null,
      timer: null
    };
    state.timer = setTimeout(() => {
      handleMenuEvent({ type: 'closed', menuId: menuId, selected: null });
    }, 11 * 60 * 1000);
    if (typeof state.timer.unref === 'function') state.timer.unref();
    openMenus.set(menuId, state);
    this._openMenuId = menuId;
    this.emit('menu-will-show');

    const payloadJson = JSON.stringify(payload);

    mainConnection.request('newt:windowAction', payloadJson).catch((error) => {
      handleMenuEvent({ type: 'closed', menuId: menuId, selected: null });
      console.error('[newt] menu.popup failed:', error);
    });
  }

  closePopup() {
    const menuId = this._openMenuId;
    if (!menuId || !openMenus.has(menuId)) return;
    mainConnection.request('newt:windowAction', JSON.stringify({
      action: 'menu:closePopup',
      menuId: menuId
    })).catch(() => {});
  }
}

function handleMenuEvent(raw) {
  if (!raw || typeof raw !== 'object' || raw.type !== 'closed') return;
  const menuId = typeof raw.menuId === 'string' && MENU_ROUTING_RE.test(raw.menuId)
    ? raw.menuId : '';
  if (!menuId) return;
  const state = openMenus.get(menuId);
  if (!state) return;
  openMenus.delete(menuId);
  if (state.timer) clearTimeout(state.timer);



  const selected = raw.selected && typeof raw.selected === 'object' ? raw.selected : null;
  if (selected && MENU_ROUTING_RE.test(String(selected.routingId || ''))) {
    const item = state.registry.get(String(selected.routingId));
    if (item) {



      if (typeof selected.checked === 'boolean') {
        item.checked = selected.checked;
        if (item.type === 'radio' && item.checked) {
          const uncheckSiblings = (list) => {
            for (const sib of list) {
              if (sib !== item && sib.type === 'radio') sib.checked = false;
              if (sib.submenu) uncheckSiblings(sib.submenu.items);
            }
          };
          uncheckSiblings(state.menu.items);
        }
      }
      if (typeof item.click === 'function') {
        try { item.click(item, state.window); }
        catch (error) { console.error('[newt] MenuItem click failed:', error); }
      }
    }
  }
  if (state.menu._openMenuId === menuId) state.menu._openMenuId = null;
  state.menu.emit('menu-will-close');
}

app.on('closed', () => {
  Array.from(openMenus.keys()).forEach((menuId) => {
    handleMenuEvent({ type: 'closed', menuId: menuId, selected: null });
  });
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





const SESSION_ID_BASE = 100000;



let nextTempUserContextId = 1000000000 + Math.floor(Math.random() * 1000000000);
let sessionRegistryLoaded = false;
let sessionRegistry = {};
const sessionsByPartition = new Map();
const sessionsByUserContextId = new Map();

function loadSessionRegistry() {
  if (sessionRegistryLoaded) return;
  sessionRegistryLoaded = true;
  try {
    const file = path.join(app.getPath('userData'), 'sessions.json');
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          sessionRegistry = parsed;
        }
      } catch (e) {
        try { fs.renameSync(file, file + '.corrupt-' + Date.now()); } catch (_) {}
        console.error('[newt] corrupt sessions registry moved aside:', e && e.message);
      }
    }
  } catch (e) {
    console.error('[newt] session registry load failed:', e);
  }
}

function saveSessionRegistry() {
  loadSessionRegistry();
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'sessions.json');
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(sessionRegistry, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function allocatePersistentSessionId(name) {
  loadSessionRegistry();
  const existing = sessionRegistry[name];
  if (Number.isSafeInteger(existing) && existing >= SESSION_ID_BASE) return existing;
  const used = new Set(Object.values(sessionRegistry).filter(Number.isSafeInteger));
  let id = SESSION_ID_BASE;
  while (used.has(id)) id++;
  sessionRegistry[name] = id;
  saveSessionRegistry();
  return id;
}

const pendingCookieOps = new Map();
let nextCookieOpId = 1;

function validateCookieDetails(op, details) {
  const d = details && typeof details === 'object' ? details : {};
  const bad = (msg) => { throw new TypeError('cookies.' + op + ': ' + msg); };
  if (d.url !== undefined && d.url !== null && typeof d.url !== 'string') bad('url must be a string');
  if (d.url) {
    try {
      const u = new URL(d.url);
      if (!['http:', 'https:', 'file:'].includes(u.protocol)) bad('url protocol must be http, https or file');
    } catch (e) {
      if (e instanceof TypeError && /cookies\./.test(e.message)) throw e;
      bad('url is not a valid URL');
    }
  }
  if (d.name !== undefined && (typeof d.name !== 'string' || /[\s;=,\u0000-\u001f\u007f]/.test(d.name))) {
    bad('name must be a valid cookie name');
  }
  if (d.value !== undefined && typeof d.value !== 'string') bad('value must be a string');
  if (d.domain !== undefined && (typeof d.domain !== 'string' || !d.domain.trim())) bad('domain must be a non-empty string');
  if (d.path !== undefined && (typeof d.path !== 'string' || !d.path.startsWith('/'))) bad('path must start with /');
  if (d.expirationDate !== undefined &&
      (typeof d.expirationDate !== 'number' || !Number.isFinite(d.expirationDate) || d.expirationDate <= 0)) {
    bad('expirationDate must be a positive number (seconds since epoch)');
  }
  if (d.secure !== undefined && typeof d.secure !== 'boolean') bad('secure must be a boolean');
  if (d.httpOnly !== undefined && typeof d.httpOnly !== 'boolean') bad('httpOnly must be a boolean');
  if (d.session !== undefined && typeof d.session !== 'boolean') bad('session must be a boolean');
  if (d.sameSite !== undefined && !['unspecified', 'no_restriction', 'lax', 'strict'].includes(d.sameSite)) {
    bad('sameSite must be unspecified, no_restriction, lax or strict');
  }
  if (op === 'set') {
    if (!d.url) bad('url is required');
    if (!d.name) bad('name is required');
  }
  if (op === 'remove') {
    if (!d.url && !d.domain) bad('url or domain is required');
    if (!d.name) bad('name is required');
  }
  return d;
}

function cookieRequest(sess, op, details) {
  let d;
  try { d = validateCookieDetails(op, details); } catch (e) { return Promise.reject(e); }
  return new Promise((resolve, reject) => {
    const opId = 'ck' + (nextCookieOpId++) + '-' + process.pid;
    const timer = setTimeout(() => {
      if (pendingCookieOps.delete(opId)) reject(new Error('cookies.' + op + ' timed out'));
    }, 10000);
    pendingCookieOps.set(opId, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); }
    });
    mainConnection.request('newt:windowAction', JSON.stringify(Object.assign({
      action: 'cookies:' + op,
      cookieOpId: opId,
      userContextId: sess._userContextId
    }, {
      url: d.url || '',
      domain: d.domain || '',
      name: d.name || '',
      value: typeof d.value === 'string' ? d.value : '',
      path: d.path || '',
      secure: !!d.secure,
      httpOnly: !!d.httpOnly,
      session: typeof d.session === 'boolean' ? d.session : null,
      expirationDate: typeof d.expirationDate === 'number' ? d.expirationDate : null,
      sameSite: d.sameSite || ''
    }))).catch((error) => {
      const pending = pendingCookieOps.get(opId);
      if (!pending) return;
      pendingCookieOps.delete(opId);
      clearTimeout(timer);
      reject(error);
    });
  });
}










const PERMISSION_TYPE_KEYS = {
  'geo': 'geo',
  'geolocation': 'geo',
  'desktop-notification': 'desktop-notification',
  'notifications': 'desktop-notification'
};
const PERMISSION_DECISIONS = ['granted', 'denied', 'prompt'];
const DEFAULT_PERMISSION_TIMEOUT_MS = 30000;

const pendingPermissionOps = new Map();
let nextPermissionOpId = 1;
const pendingLivePermissionRequests = new Map();
let permissionsInitRequested = false;

function permissionDebugLog(...args) {
  if (process.env.NEWT_DEBUG) console.log('[newt-perm]', ...args);
}

function normalizePermissionType(op, permission) {
  const key = typeof permission === 'string' ? PERMISSION_TYPE_KEYS[permission] : undefined;
  if (!key) {
    throw new TypeError('permissions.' + op + ': unsupported permission ' +
      JSON.stringify(permission) +
      '; supported permissions are "geo" (geolocation) and "desktop-notification" (notifications)');
  }
  return key;
}

function normalizePermissionOrigin(op, origin) {
  if (typeof origin !== 'string' || !origin.trim()) {
    throw new TypeError('permissions.' + op + ': origin must be a non-empty string');
  }
  let url;
  try { url = new URL(origin); } catch (e) {
    throw new TypeError('permissions.' + op + ': origin is not a valid URL or origin');
  }
  if (!['http:', 'https:', 'file:'].includes(url.protocol)) {
    throw new TypeError('permissions.' + op + ': origin protocol must be http, https or file');
  }
  if (!url.origin || url.origin === 'null') {
    throw new TypeError('permissions.' + op + ': origin has no serialized origin');
  }
  return url.origin;
}

function permissionRequest(sess, op, origin, permission, decision) {
  let cleanOrigin;
  let key;
  try {
    cleanOrigin = normalizePermissionOrigin(op, origin);
    key = normalizePermissionType(op, permission);
    if (op === 'set' && !PERMISSION_DECISIONS.includes(decision)) {
      throw new TypeError('permissions.set: decision must be "granted", "denied" or "prompt"');
    }
  } catch (e) { return Promise.reject(e); }





  ensurePermissionsInit();
  return new Promise((resolve, reject) => {
    const opId = 'pm' + (nextPermissionOpId++) + '-' + process.pid;
    const timer = setTimeout(() => {
      if (pendingPermissionOps.delete(opId)) reject(new Error('permissions.' + op + ' timed out'));
    }, 10000);
    pendingPermissionOps.set(opId, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); }
    });
    mainConnection.request('newt:windowAction', JSON.stringify({
      action: 'permissions:' + op,
      permissionOpId: opId,
      userContextId: sess._userContextId,
      origin: cleanOrigin,
      permission: key,
      decision: decision || ''
    })).catch((error) => {
      const pending = pendingPermissionOps.get(opId);
      if (!pending) return;
      pendingPermissionOps.delete(opId);
      clearTimeout(timer);
      reject(error);
    });
  });
}

function ensurePermissionsInit() {
  if (permissionsInitRequested) return;
  permissionsInitRequested = true;
  mainConnection.request('newt:windowAction', JSON.stringify({ action: 'permissions:init' }))
    .catch((e) => { permissionDebugLog('init request failed', e && e.message); });
}

function sendPermissionHandlerState(sess) {
  ensurePermissionsInit();
  mainConnection.request('newt:windowAction', JSON.stringify({
    action: 'permissions:setHandler',
    userContextId: sess._userContextId,
    hasHandler: typeof sess._permissionRequestHandler === 'function',
    timeoutMs: sess._permissionRequestTimeoutMs
  })).catch((e) => { permissionDebugLog('setHandler request failed', e && e.message); });
}

function respondPermissionRequest(requestId, allowed) {
  mainConnection.request('newt:windowAction', JSON.stringify({
    action: 'permissions:respond',
    requestId: requestId,
    decision: allowed ? 'granted' : 'denied'
  })).catch(() => {});
}

function handlePermissionRequestEvent(ev) {
  if (!ev || typeof ev !== 'object' || !ev.requestId) return;
  const requestId = String(ev.requestId);
  const userContextId = Number(ev.userContextId) || 0;
  const sess = sessionsByUserContextId.get(userContextId);
  const handler = sess && sess._permissionRequestHandler;
  if (typeof handler !== 'function') {
    respondPermissionRequest(requestId, false);
    return;
  }
  const info = {
    origin: String(ev.origin || ''),
    permission: String(ev.permission || ''),
    type: String(ev.type || ''),
    userContextId: userContextId,
    partition: sess.partition || ''
  };
  const timeoutMs = sess._permissionRequestTimeoutMs;
  const timer = setTimeout(() => {
    if (pendingLivePermissionRequests.delete(requestId)) {
      permissionDebugLog('handler timeout, denying', requestId, info.permission);
      respondPermissionRequest(requestId, false);
    }
  }, timeoutMs);
  pendingLivePermissionRequests.set(requestId, { timer });
  const settle = (allowed) => {
    const pending = pendingLivePermissionRequests.get(requestId);
    if (!pending) return;
    pendingLivePermissionRequests.delete(requestId);
    clearTimeout(pending.timer);
    respondPermissionRequest(requestId, allowed);
  };
  permissionDebugLog('request', requestId, info.type, info.origin, 'uci=' + userContextId);
  Promise.resolve()
    .then(() => handler(info))
    .then((value) => settle(value === true || value === 'granted' || value === 'allow'),
          (error) => {
            permissionDebugLog('handler failed, denying', requestId, error && error.message);
            settle(false);
          });
}

class Session {
  constructor(partition, userContextId) {
    this._partition = partition;
    this._userContextId = userContextId;
    this._permissionRequestHandler = null;
    this._permissionRequestTimeoutMs = DEFAULT_PERMISSION_TIMEOUT_MS;
    this.cookies = {
      get: (details) => cookieRequest(this, 'get', details || {}),
      set: (details) => cookieRequest(this, 'set', details || {}),
      remove: (details) => cookieRequest(this, 'remove', details || {})
    };
    this.permissions = {
      get: (origin, permission) => permissionRequest(this, 'get', origin, permission),
      set: (origin, permission, decision) => permissionRequest(this, 'set', origin, permission, decision),
      remove: (origin, permission) => permissionRequest(this, 'remove', origin, permission)
    };
  }

  get partition() { return this._partition; }
  get userContextId() { return this._userContextId; }

  setPermissionRequestHandler(handler, options) {
    if (handler === undefined || handler === null) handler = null;
    if (handler !== null && typeof handler !== 'function') {
      throw new TypeError('setPermissionRequestHandler: handler must be a function or null');
    }
    let timeoutMs = DEFAULT_PERMISSION_TIMEOUT_MS;
    if (options !== undefined && options !== null) {
      if (typeof options !== 'object') {
        throw new TypeError('setPermissionRequestHandler: options must be an object');
      }
      if (options.timeoutMs !== undefined) {
        if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 100 || options.timeoutMs > 120000) {
          throw new TypeError('setPermissionRequestHandler: timeoutMs must be between 100 and 120000');
        }
        timeoutMs = options.timeoutMs;
      }
    }
    this._permissionRequestHandler = handler;
    this._permissionRequestTimeoutMs = timeoutMs;
    sendPermissionHandlerState(this);
  }
}

const defaultSession = new Session('', 0);
sessionsByUserContextId.set(0, defaultSession);

function fromPartition(partition) {
  const match = typeof partition === 'string'
    ? /^(persist|temp):([A-Za-z0-9._-]{1,64})$/.exec(partition)
    : null;
  if (!match) {
    throw new TypeError('Invalid partition ' + JSON.stringify(partition) +
      ': expected "persist:<name>" or "temp:<name>"');
  }
  const existing = sessionsByPartition.get(partition);
  if (existing) return existing;
  const id = match[1] === 'persist'
    ? allocatePersistentSessionId(match[2])
    : nextTempUserContextId--;
  const created = new Session(partition, id);
  sessionsByPartition.set(partition, created);
  sessionsByUserContextId.set(id, created);
  return created;
}

const session = { defaultSession, fromPartition };





function downloadDebugLog(...args) {
  if (process.env.NEWT_DEBUG) console.log('[newt-download]', ...args);
}

function mapDownloadState(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('succeed') || s.includes('complete')) return 'completed';
  if (s.includes('cancel')) return 'cancelled';
  if (s.includes('fail') || s.includes('error')) return 'failed';
  return 'in_progress';
}

const pendingDownloadOps = new Map();
let nextDownloadOpId = 1;

function downloadCancelRequest(downloadId) {
  return new Promise((resolve, reject) => {
    const opId = 'dc' + (nextDownloadOpId++) + '-' + process.pid;
    const timer = setTimeout(() => {
      if (pendingDownloadOps.delete(opId)) reject(new Error('download cancel timed out'));
    }, 10000);
    pendingDownloadOps.set(opId, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); }
    });
    mainConnection.request('newt:windowAction', JSON.stringify({
      action: 'download:cancel', downloadOpId: opId, downloadId: downloadId
    })).catch((error) => {
      const pending = pendingDownloadOps.get(opId);
      if (!pending) return;
      pendingDownloadOps.delete(opId);
      clearTimeout(timer);
      reject(error);
    });
  });
}

class DownloadItem extends EventEmitter {
  constructor(id) {
    super();
    this._id = id;
    this.url = '';
    this.path = '';
    this.filename = '';
    this.receivedBytes = 0;
    this.totalBytes = null;
    this.percent = null;
    this.state = 'in_progress';
    this.error = null;
  }

  _applySnapshot(s) {
    const prevState = this.state;
    const prevBytes = this.receivedBytes;
    const snap = s && typeof s === 'object' ? s : {};
    if (typeof snap.url === 'string') this.url = snap.url;
    if (typeof snap.path === 'string') this.path = snap.path;
    if (typeof snap.filename === 'string') this.filename = snap.filename;
    else if (this.path) this.filename = this.path.split('/').pop() || '';
    if (typeof snap.receivedBytes === 'number' && Number.isFinite(snap.receivedBytes)) {
      this.receivedBytes = snap.receivedBytes;
    }
    if (typeof snap.totalBytes === 'number' && snap.totalBytes > 0) {
      this.totalBytes = snap.totalBytes;
    }
    this.percent = this.totalBytes
      ? Math.round((this.receivedBytes / this.totalBytes) * 1000) / 10
      : null;
    this.state = mapDownloadState(snap.state);
    this.error = typeof snap.error === 'string' && snap.error ? snap.error : null;
    return { prevState, prevBytes };
  }

  cancel() {
    return downloadCancelRequest(this._id);
  }
}

const downloads = new EventEmitter();
downloads._items = new Map();
let downloadsInitRequested = false;

function ensureDownloadsInit() {
  if (downloadsInitRequested) return;
  downloadsInitRequested = true;
  mainConnection.request('newt:windowAction', JSON.stringify({ action: 'downloads:init' }))
    .catch((e) => { downloadDebugLog('init request failed', e && e.message); });
}

downloads.on('newListener', (eventName) => {
  if (eventName === 'newListener') return;
  ensureDownloadsInit();
});

function handleDownloadEvent(ev) {
  if (!ev || typeof ev !== 'object' || !ev.id) return;
  downloadDebugLog('event', ev.kind, ev.id, ev.snapshot && ev.snapshot.state);
  if (ev.kind === 'removed') {
    const existing = downloads._items.get(ev.id);
    if (existing) {
      downloads._items.delete(ev.id);
      existing.emit('removed', existing);
    }
    return;
  }
  let item = downloads._items.get(ev.id);
  const isNew = !item;
  if (isNew) {
    item = new DownloadItem(ev.id);
    downloads._items.set(ev.id, item);
  }
  const { prevState, prevBytes } = item._applySnapshot(ev.snapshot);
  if (isNew || ev.kind === 'started') {
    if (!isNew && ev.kind === 'started') return;
    downloads.emit('started', item);
    item.emit('started', item);
    return;
  }
  if (item.state !== prevState) {
    if (item.state === 'completed') {
      downloads.emit('done', item);
      item.emit('done', item);
    } else if (item.state === 'failed') {
      downloads.emit('failed', item);
      item.emit('failed', item);
    } else if (item.state === 'cancelled') {
      downloads.emit('cancelled', item);
      item.emit('cancelled', item);
    } else if (item.receivedBytes !== prevBytes) {
      downloads.emit('progress', item);
      item.emit('progress', item);
    }
    return;
  }
  if (item.state === 'in_progress' && item.receivedBytes !== prevBytes) {
    downloads.emit('progress', item);
    item.emit('progress', item);
  }
}

class WebContents extends EventEmitter {


  constructor(viewId) {
    super();
    if (!Number.isSafeInteger(viewId) || viewId <= 0) {
      throw new Error('WebContents cannot be constructed directly; obtain it from WebContentsView.webContents');
    }
    this._viewId = viewId;
    this._url = '';
    this._title = '';
    this._canGoBack = false;
    this._canGoForward = false;
    this._userAgent = '';
    this._pendingUrl = '';
    this._zoomFactor = 1;
    this._navigationEntries = [];
    this._navigationActiveIndex = -1;
    this.navigationHistory = {
      getAllEntries: () => this._getNavigationEntries(),
      getActiveIndex: () => this._getNavigationActiveIndex()
    };
  }

  get session() {
    const view = webContentsViews.get(this._viewId);
    return (view && view._session) || defaultSession;
  }

  _getNavigationEntries() {
    return this._navigationEntries.map((entry) => ({
      url: entry.url || '',
      title: entry.title || ''
    }));
  }

  _getNavigationActiveIndex() {
    return this._navigationActiveIndex;
  }

  _requestNavigationInfo() {
    const view = webContentsViews.get(this._viewId);
    if (!view || view._state !== 'created') return Promise.resolve();
    return view._performAction('view:historyInfo').then((info) => {
      if (info && typeof info === 'object') {
        this._navigationEntries = Array.isArray(info.entries) ? info.entries : [];
        this._navigationActiveIndex = Number.isInteger(info.index) ? info.index : -1;
      }
      return info;
    }).catch(() => {});
  }

  loadURL(url) {
    const nextUrl = String(url);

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
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve(false);
    return view._performAction('view:goBack');
  }

  goForward() {
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve(false);
    return view._performAction('view:goForward').then((result) => {
      this._requestNavigationInfo();
      return result;
    });
  }

  goToOffset(offset) {
    const target = Number(offset);
    if (!Number.isInteger(target)) return Promise.reject(new TypeError('offset must be an integer'));
    return this._requestNavigationInfo().then(() => {
      const active = this._navigationActiveIndex;
      const entries = this._navigationEntries;
      const index = active + target;
      if (active < 0 || index < 0 || index >= entries.length) {
        return false;
      }
      return this.goToIndex(index);
    });
  }

  canGoToOffset(offset) {
    const target = Number(offset);
    if (!Number.isInteger(target)) return false;
    const active = this._navigationActiveIndex;
    const index = active + target;
    return active >= 0 && index >= 0 && index < this._navigationEntries.length;
  }

  goToIndex(index) {
    const target = Number(index);
    if (!Number.isInteger(target) || target < 0) {
      return Promise.reject(new TypeError('index must be a non-negative integer'));
    }
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve(false);
    return view._performAction('view:goToIndex', { index: target }).then((result) => {
      this._requestNavigationInfo();
      return result;
    });
  }

  loadFile(filePath) {
    const target = String(filePath || '').trim();
    if (!target) return Promise.reject(new TypeError('filePath must be a non-empty string'));
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') {
      this._pendingUrl = target;
      return Promise.resolve();
    }
    const resolvedPath = path.isAbsolute(target) ? target : path.resolve(APP_DIR, target);
    return view._performAction('view:loadFile', { path: resolvedPath }).then((result) => {
      this._url = target;
      return result;
    });
  }

  reload() {
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve(false);
    return view._performAction('view:reload').then((result) => {
      this._requestNavigationInfo();
      return result;
    });
  }

  reloadIgnoringCache() {
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve(false);
    return view._performAction('view:reloadIgnoringCache').then((result) => {
      this._requestNavigationInfo();
      return result;
    });
  }

  stop() {
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve(false);
    return view._performAction('view:stop');
  }

  focus() {
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    return view._performAction('view:focus', {}).then(() => true);
  }

  executeJavaScript(code) {
    if (typeof code !== 'string') {
      return Promise.reject(new TypeError('executeJavaScript code must be a string'));
    }
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    return view._performAction('view:executeJavaScript', { code: code });
  }

  insertCSS(css) {
    if (typeof css !== 'string') {
      return Promise.reject(new TypeError('insertCSS css must be a string'));
    }
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    return view._performAction('view:insertCSS', { css: css });
  }

  removeCSS(key) {
    if (typeof key !== 'string' || !key) {
      return Promise.reject(new TypeError('removeCSS key must be a non-empty string'));
    }
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    return view._performAction('view:removeCSS', { key: key });
  }

  getZoomFactor() {
    return this._zoomFactor;
  }

  setZoomFactor(factor) {
    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0.1 || factor > 10) {
      return Promise.reject(new RangeError('Zoom factor must be a finite number between 0.1 and 10'));
    }
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    this._zoomFactor = factor;
    return view._performAction('view:setZoom', { factor: factor }).then(() => true);
  }

  findInPage(text, options = {}) {
    if (typeof text !== 'string') {
      return Promise.reject(new TypeError('findInPage text must be a string'));
    }
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    const opts = options && typeof options === 'object' ? options : {};
    return view._performAction('view:findInPage', {
      text: text,
      caseSensitive: !!opts.caseSensitive,
      forward: opts.forward !== false
    });
  }

  stopFindInPage() {
    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    return view._performAction('view:stopFindInPage', {});
  }

  getURL() { return this._url; }
  getTitle() { return this._title; }
  canGoBack() { return this._canGoBack; }
  canGoForward() { return this._canGoForward; }

  setUserAgent(userAgent) {
    this._userAgent = String(userAgent || '');

    const view = webContentsViews.get(this._viewId);
    if (!view) return Promise.reject(new Error('WebContentsView does not exist: ' + this._viewId));
    if (view._state === 'new') return Promise.resolve();
    return view._performAction('view:setUserAgent', { userAgent: this._userAgent });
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



        if (restoreVisibility) {
          return view._performAction('view:setVisible', { visible: view._visible });
        }
        return true;
      }).catch((error) => {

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
    if (options.session !== undefined && !(options.session instanceof Session)) {
      throw new TypeError('WebContentsView session option must be session.defaultSession or session.fromPartition()');
    }
    this._session = options.session || defaultSession;
    this._userContextId = this._session._userContextId;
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


  destroy() {
    return this._destroy();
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
      userAgent,
      userContextId: this._userContextId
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




let activeBrowserWindow = null;

class BrowserWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    if (activeBrowserWindow) {
      throw new Error('Only one BrowserWindow is supported per process in Newt 1.0.0');
    }
    activeBrowserWindow = this;
    this.options = options;
    this._size = {
      width: Math.round(Number(options.width) || 1024),
      height: Math.round(Number(options.height) || 768)
    };
    this._closedEmitted = false;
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

  getSize() {
    return { width: this._size.width, height: this._size.height };
  }

  _emitClosedOnce() {
    if (this._closedEmitted) return;
    this._closedEmitted = true;
    this.emit('closed');
  }

  _receiveWindowEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.event === 'resize') {
      const width = Number(ev.width);
      const height = Number(ev.height);
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
      const size = { width: Math.round(width), height: Math.round(height) };
      if (size.width === this._size.width && size.height === this._size.height) return;
      this._size = size;
      this.emit('resize', { width: size.width, height: size.height });
    } else if (ev.event === 'focus') {
      this.emit('focus');
    } else if (ev.event === 'closed') {
      this._emitClosedOnce();
    }
  }



  sendToRenderer(channel, ...args) {
    return mainConnection.request('newt:sendToRenderer',
                                  encodePayload({ channel, args }));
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
    if (typeof channel !== 'string' || !channel) {
      throw new TypeError('ipcMain.handle channel must be a non-empty string');
    }
    if (typeof handler !== 'function') {
      throw new TypeError('ipcMain.handle handler must be a function');
    }
    ipcHandlers.set(channel, handler);
  },
  removeHandler(channel) {
    ipcHandlers.delete(channel);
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





const rendererListeners = new Map();

function createIpcRendererEvent(channel) {
  return { sender: 'main', channel: String(channel) };
}

function addRendererListener(channel, listener, onceOnly) {
  if (typeof listener !== 'function') {
    throw new TypeError('ipcRenderer listener must be a function');
  }
  const record = { listener: listener, wrapped: null, once: !!onceOnly };
  const wrapped = (data) => {
    if (record.once) removeRendererListener(channel, listener, wrapped);
    const decoded = decodePayload(data);
    const args = Array.isArray(decoded) ? decoded : [decoded];
    listener(createIpcRendererEvent(channel), ...args);
  };
  record.wrapped = wrapped;
  if (!rendererListeners.has(channel)) rendererListeners.set(channel, []);
  rendererListeners.get(channel).push(record);
  mainConnection.on(channel, wrapped);
}

function removeRendererListener(channel, listener, wrappedToRemove) {
  const records = rendererListeners.get(channel);
  if (!records) return false;
  const index = records.findIndex((item) =>
    item.listener === listener &&
    (!wrappedToRemove || item.wrapped === wrappedToRemove));
  if (index === -1) return false;
  const [removed] = records.splice(index, 1);
  mainConnection.off(channel, removed.wrapped);
  if (records.length === 0) rendererListeners.delete(channel);
  return true;
}

const ipcRenderer = {
  invoke(channel, ...args) {


    return mainConnection.request(channel, encodePayload(args)).then(decodePayload);
  },
  on(channel, listener) {
    addRendererListener(channel, listener, false);
  },
  once(channel, listener) {
    addRendererListener(channel, listener, true);
  },
  removeListener(channel, listener) {
    removeRendererListener(channel, listener, null);
  },
  off(channel, listener) {
    removeRendererListener(channel, listener, null);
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

  const preloadModules = new Set(['newt', '@newtjs/newt']);

  const sandbox = {
    process: safeProcess,
    require: (id) => {
      if (preloadModules.has(id)) return { contextBridge, ipcRenderer };
      throw new Error('require is limited to "newt" and "@newtjs/newt" in preload');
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

    if (channel === 'newt:menuEvent') {
      let ev;
      try { ev = JSON.parse(data || '{}'); } catch (e) { ev = {}; }
      handleMenuEvent(ev);
      return { ok: true, result: 'ok' };
    }

    if (channel === 'newt:viewEvent') {
      let ev;
      try { ev = JSON.parse(data || '{}'); } catch (e) { ev = {}; }
      const view = webContentsViews.get(Number(ev.id));
      if (view && view.webContents) {
        const wc = view.webContents;
        const previousTitle = wc._title;



        if (typeof ev.url === 'string' && ev.url && ev.url !== 'about:blank') wc._url = ev.url;
        if (typeof ev.title === 'string' && ev.title) wc._title = ev.title;
        if (typeof ev.canGoBack === 'boolean') wc._canGoBack = ev.canGoBack;
        if (typeof ev.canGoForward === 'boolean') wc._canGoForward = ev.canGoForward;
        if (ev.event === 'did-start-loading') wc.emit('did-start-loading');
        else if (ev.event === 'did-finish-load') {
          wc._requestNavigationInfo();
          wc.emit('did-finish-load');
        }
        else if (ev.event === 'did-navigate') {
          wc._requestNavigationInfo();
          wc.emit('did-navigate', {}, wc._url);
        }
        else if (ev.event === 'did-fail-load') {
          const errorCode = typeof ev.errorCode === 'number' && Number.isFinite(ev.errorCode)
            ? ev.errorCode : null;
          const errorDescription = typeof ev.errorDescription === 'string' && ev.errorDescription
            ? ev.errorDescription.slice(0, 256) : null;
          const validatedURL = typeof ev.validatedURL === 'string' && ev.validatedURL &&
              ev.validatedURL !== 'about:blank'
            ? ev.validatedURL.slice(0, 4096) : (wc._url || null);
          wc.emit('did-fail-load', {}, {
            errorCode: errorCode,
            errorDescription: errorDescription,
            validatedURL: validatedURL,
            isMainFrame: true
          });
        }
        else if (ev.event === 'did-stop-loading') {
          wc.emit('did-stop-loading');
        }
        else if (ev.event === 'did-navigate-in-page') {
          wc.emit('did-navigate-in-page', {}, wc._url, true);
        }
        else if (ev.event === 'page-favicon-updated') {
          const favicons = Array.isArray(ev.favicons)
            ? ev.favicons.filter((x) => typeof x === 'string' && x).slice(0, 8)
            : [];
          if (favicons.length) wc.emit('page-favicon-updated', {}, favicons);
        }
        else if (ev.event === 'context-menu') {
          wc.emit('context-menu', {
            sender: wc,


            preventDefault() {}
          }, sanitizeContextParams(ev.params));
        }


        if (wc._title && wc._title !== previousTitle) wc.emit('page-title-updated', {}, wc._title);
      }
      return { ok: true, result: 'ok' };
    }

    if (channel === 'newt:downloadEvent') {
      downloadDebugLog('raw downloadEvent len=' + String(data || '').length);
      let ev;
      try { ev = JSON.parse(data || '{}'); } catch (e) { downloadDebugLog('downloadEvent parse failed', e && e.message); ev = {}; }
      handleDownloadEvent(ev);
      return { ok: true, result: 'ok' };
    }

    if (channel === 'newt:downloadResult') {
      let res;
      try { res = JSON.parse(data || '{}'); } catch (e) { res = {}; }
      const pending = pendingDownloadOps.get(String(res.downloadOpId || ''));
      if (pending) {
        pendingDownloadOps.delete(String(res.downloadOpId));
        if (res.ok) pending.resolve(res.result === undefined ? true : res.result);
        else pending.reject(new Error(String(res.error || 'Download operation failed')));
      }
      return { ok: true, result: 'ok' };
    }

    if (channel === 'newt:cookiesResult') {
      let res;
      try { res = JSON.parse(data || '{}'); } catch (e) { res = {}; }
      const pending = pendingCookieOps.get(String(res.cookieOpId || ''));
      if (pending) {
        pendingCookieOps.delete(String(res.cookieOpId));
        if (res.ok) pending.resolve(res.result === undefined ? true : res.result);
        else pending.reject(new Error(String(res.error || 'Cookie operation failed')));
      }
      return { ok: true, result: 'ok' };
    }

    if (channel === 'newt:permissionRequest') {
      let ev;
      try { ev = JSON.parse(data || '{}'); } catch (e) { ev = {}; }
      handlePermissionRequestEvent(ev);
      return { ok: true, result: 'ok' };
    }

    if (channel === 'newt:permissionsResult') {
      let res;
      try { res = JSON.parse(data || '{}'); } catch (e) { res = {}; }
      const pending = pendingPermissionOps.get(String(res.permissionOpId || ''));
      if (pending) {
        pendingPermissionOps.delete(String(res.permissionOpId));
        if (res.ok) pending.resolve(res.result === undefined ? true : res.result);
        else pending.reject(new Error(String(res.error || 'Permission operation failed')));
      }
      return { ok: true, result: 'ok' };
    }

    if (channel === 'newt:browserWindowEvent') {
      let ev;
      try { ev = JSON.parse(data || '{}'); } catch (e) { ev = {}; }
      if (activeBrowserWindow) activeBrowserWindow._receiveWindowEvent(ev);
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
    const event = { sender: activeBrowserWindow, channel: channel };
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

function encodeDialogOptions(options, save) {
  const opts = options && typeof options === 'object' ? options : {};
  const clean = (value) => String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  const patterns = [];
  if (Array.isArray(opts.filters)) {
    for (const filter of opts.filters) {
      if (!filter || typeof filter !== 'object') continue;
      const name = clean(filter.name).replace(/\|/g, '-');
      const exts = Array.isArray(filter.extensions)
        ? filter.extensions.map((e) => clean(e).replace(/^\.+/, '')).filter(Boolean)
        : [];
      const globs = exts.map((e) => '*.' + e.replace(/[^A-Za-z0-9*_-]/g, ''));
      if (globs.length) patterns.push((name || 'Files') + ' | ' + globs.join(' '));
    }
  }
  const multiple = Array.isArray(opts.properties) && opts.properties.includes('multiSelections');
  return JSON.stringify({
    title: clean(opts.title),
    defaultPath: clean(opts.defaultPath),
    filters: patterns.join('\n'),
    multiple: multiple ? 'true' : 'false',
    save: save ? 'true' : 'false'
  });
}

const dialog = {
  async showOpenDialog(options = {}) {
    const result = await mainConnection.request('dialog:openFile', encodeDialogOptions(options, false));
    if (!result) return { canceled: true, filePaths: [] };
    const multiple = Array.isArray(options.properties) && options.properties.includes('multiSelections');
    const filePaths = multiple ? String(result).split(':').filter(Boolean) : [result];
    return { canceled: false, filePaths: filePaths, filePath: filePaths[0] };
  },

  async showSaveDialog(options = {}) {
    const result = await mainConnection.request('dialog:saveFile', encodeDialogOptions(options, true));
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
    const onWayland = !!process.env.WAYLAND_DISPLAY;
    const result = spawnSync(onWayland ? 'wl-copy' : 'xclip',
                             onWayland ? [] : ['-selection', 'clipboard'],
                             { input: value, encoding: 'utf8', stdio: ['pipe', 'ignore', 'ignore'] });
    return !result.error && result.status === 0;
  }
};

module.exports = {
  app,
  session,
  downloads,
  DownloadItem,
  Menu,
  MenuItem,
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
