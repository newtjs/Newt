'use strict';




const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const EventEmitter = require('node:events');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const SOCKET = process.env.NEWT_IPC_SOCKET || '';
const WORKER_SOCKET = process.env.NEWT_IPC_WORKER_SOCKET || '';
const APP_DIR = process.env.NEWT_APP_DIR || process.cwd();

class IpcConnection {
  constructor(socketPath, { outgoing = true } = {}) {
    this.socketPath = socketPath;
    this.outgoing = outgoing;
    this.nextId = 1;
    this.pending = new Map();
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
    this.socket = net.createConnection(this.socketPath);
    this.socket.on('connect', () => {
      this.connected = true;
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

const app = {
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
};



class BrowserWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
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

function parseArgs(data) {
  if (!data) return [];
  try {
    const parsed = JSON.parse(data);
    if (Array.isArray(parsed)) return parsed;
    return [parsed];
  } catch (e) {
    return [data];
  }
}

function stringifyResult(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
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
  invoke(channel, data = '') {
    return mainConnection.request(channel, data);
  },
  send(channel, data = '') {
    mainConnection.request(channel, data).catch(() => {});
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

  const requireFromPreload = createRequire(preloadPath);
  const sandbox = {
    require: requireFromPreload,
    console,
    process,
    Buffer,
    URL,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    module: { exports: {} },
    exports: {},
    __dirname: path.dirname(preloadPath),
    __filename: preloadPath,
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
      let args = [];
      try { args = JSON.parse(call[1] || '[]'); } catch (e) { args = []; }
      const result = await fn(...args);
      return { ok: true, result: stringifyResult(result) };
    }

    const handler = ipcHandlers.get(channel);
    if (!handler) throw new Error(`No ipcMain handler for "${channel}"`);
    const event = { sender: null, reply: (channelName, value) => {
      mainConnection.request(channelName, stringifyResult(value)).catch(() => {});
    } };
    const result = await handler(event, ...parseArgs(data));
    return { ok: true, result: stringifyResult(result) };
  } catch (error) {
    return {
      ok: false,
      error: String(error && error.message ? error.message : error)
    };
  }
};

module.exports = {
  app,
  BrowserWindow,
  ipcMain,
  ipcRenderer,
  contextBridge
};
