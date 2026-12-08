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

workerConnection.on('newt:appEvent', (data) => {
  app.emit(decodePayload(data));
});

workerConnection.on('newt:rendererEvent', (raw) => {
  const payload = decodePayload(raw);
  if (!payload || typeof payload !== 'object') return;
  mainConnection.emit(payload.channel, encodePayload(payload.args || []));
});



class WebContents {
  send(channel, ...args) {
    return mainConnection.request('newt:sendToRenderer',
                                  encodePayload({ channel, args }));
  }
}

class BrowserWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.webContents = new WebContents();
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
  WebContents,
  ipcMain,
  ipcRenderer,
  contextBridge,
  shell,
  dialog,
  clipboard
};
