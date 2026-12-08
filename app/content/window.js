

(function () {
  "use strict";

  const Cc = Components.classes;
  const Ci = Components.interfaces;
  const Cu = Components.utils;

  function log(message) {
    dump("[NewtJS] " + message + "\n");
  }

  function getEnv(name, fallback) {
    try {
      const env = Cc["@mozilla.org/process/environment;1"]
                    .getService(Ci.nsIEnvironment);
      const value = env.get(name);
      return (value === null || value === undefined || value === "")
        ? fallback
        : value;
    } catch (e) {
      return fallback;
    }
  }

  
  function applyWindowConfig() {
    const root = document.documentElement;

    const title = getEnv("NEWT_WIN_TITLE", "Newt.js");
    root.setAttribute("title", title);
    try {
      window.title = title;
    } catch (e) {
      
    }

    const width = parseInt(getEnv("NEWT_WIN_WIDTH", ""), 10);
    const height = parseInt(getEnv("NEWT_WIN_HEIGHT", ""), 10);
    if (Number.isInteger(width) && width > 0 &&
        Number.isInteger(height) && height > 0) {
      root.setAttribute("width", String(width));
      root.setAttribute("height", String(height));
      try {
        window.resizeTo(width, height);
      } catch (e) {
        log("resizeTo no disponible: " + e);
      }
    }

    const frame = getEnv("NEWT_WIN_FRAME", "true");
    if (frame === "false" || frame === "0") {
      root.setAttribute("hidechrome", "true");
    } else {
      root.removeAttribute("hidechrome");
    }
  }

  
  function getAppURL() {
    const appDir = getEnv("NEWT_APP_DIR", "");
    if (!appDir) return null;

    const entryFile = getEnv("NEWT_ENTRY_FILE", "index.html") || "index.html";

    const ioService = Cc["@mozilla.org/network/io-service;1"]
                        .getService(Ci.nsIIOService);

    const dirFile = Cc["@mozilla.org/file/local;1"]
                      .createInstance(Ci.nsIFile);
    dirFile.initWithPath(appDir);
    const dirURI = ioService.newFileURI(dirFile);
    const baseURI = ioService.newURI(dirURI.spec.replace(/\/?$/, "/"), null, null);

    const resHandler = ioService.getProtocolHandler("resource")
                                .QueryInterface(Ci.nsIResProtocolHandler);
    resHandler.setSubstitution("newt-app", baseURI);

    const relative = entryFile.split("/").map(encodeURIComponent).join("/");
    return "resource://newt-app/" + relative;
  }

  function getWelcomeURL() {
    let url = "chrome://newt/content/welcome.html";
    const binPath = getEnv("NEWT_BIN_PATH", "");
    if (binPath) url += "?bin=" + encodeURIComponent(binPath);
    return url;
  }

  function loadContent() {
    const webview = document.getElementById("webview");
    if (!webview) {
      dump("[NewtJS FATAL ERROR] Could not find #webview\n");
      return;
    }

    const externalURL = getEnv("NEWT_LOAD_URL", "");
    const appURL = getAppURL();
    const url = externalURL || appURL || getWelcomeURL();
    log("Loading " + (externalURL ? "URL: " : (appURL ? "app: " : "welcome: ")) + url);
    webview.setAttribute("src", url);
  }

  

  let ipcOutput = null;
  let ipcBuffer = "";
  let nextRequestId = 1;
  const pendingRequests = new Map();

  function handleIpcResponse(line) {
    let response;
    try {
      response = JSON.parse(line);
    } catch (e) {
      log("Invalid IPC response: " + line);
      return;
    }

    const pending = pendingRequests.get(response.id);
    if (!pending) return;
    pendingRequests.delete(response.id);

    if (response.ok) {
      pending.resolve(response.result);
    } else {
      pending.reject(response.error || "IPC request failed");
    }
  }

  function initIpc() {
    const socketPath = getEnv("NEWT_IPC_SOCKET", "");
    if (!socketPath) {
      log("IPC disabled: NEWT_IPC_SOCKET is not set");
      return;
    }

    try {
      const socketFile = Cc["@mozilla.org/file/local;1"]
                           .createInstance(Ci.nsIFile);
      socketFile.initWithPath(socketPath);

      const transport = Cc["@mozilla.org/network/socket-transport-service;1"]
                          .getService(Ci.nsISocketTransportService)
                          .createUnixDomainTransport(socketFile);

      const token = getEnv("NEWT_IPC_TOKEN", "");
      if (!token) throw new Error("NEWT_IPC_TOKEN is not set");

      ipcOutput = transport.openOutputStream(0, -1, 0);
      const auth = JSON.stringify({ auth: token }) + "\n";
      ipcOutput.write(auth, auth.length);
      ipcOutput.flush();

      const input = transport.openInputStream(0, -1, 0);

      const pump = Cc["@mozilla.org/network/input-stream-pump;1"]
                     .createInstance(Ci.nsIInputStreamPump);
      pump.init(input, 0, 0, true);

      const listener = {
        onStartRequest: function () {},
        onStopRequest: function () {
          ipcOutput = null;
          const error = new Error("IPC disconnected");
          for (const pending of pendingRequests.values()) pending.reject(error);
          pendingRequests.clear();
        },
        onDataAvailable: function (request, stream, offset, count) {
          const scriptable = Cc["@mozilla.org/scriptableinputstream;1"]
                               .createInstance(Ci.nsIScriptableInputStream);
          scriptable.init(stream);
          ipcBuffer += scriptable.read(count);

          let newline;
          while ((newline = ipcBuffer.indexOf("\n")) >= 0) {
            const line = ipcBuffer.slice(0, newline);
            ipcBuffer = ipcBuffer.slice(newline + 1);
            if (line.trim()) handleIpcResponse(line);
          }
        },
        QueryInterface: ChromeUtils.generateQI([
          "nsIRequestObserver", "nsIStreamListener"
        ])
      };

      pump.asyncRead(listener, null);
      log("IPC connected: " + socketPath);
    } catch (e) {
      ipcOutput = null;
      log("IPC init error: " + e);
    }
  }

  
  function sendIpcRequest(channel, data) {
    return new Promise(function (resolve, reject) {
      if (!ipcOutput) {
        reject(new Error("IPC not connected"));
        return;
      }

      const id = nextRequestId++;
      pendingRequests.set(id, { resolve, reject });

      try {
        const payloadData = (data === undefined || data === null)
          ? ""
          : (typeof data === "string" ? data : JSON.stringify(data));
        const payload = JSON.stringify({ id, channel, data: payloadData }) + "\n";
        ipcOutput.write(payload, payload.length);
        ipcOutput.flush();
      } catch (e) {
        pendingRequests.delete(id);
        reject(e);
      }
    });
  }

  
  function invokeFromContent(scope) {
    return function (channel, data) {
      return new scope.Promise(function (resolve, reject) {
        sendIpcRequest(channel, data).then(function (result) {
          try {
            resolve(Cu.cloneInto(result, scope));
          } catch (e) {
            reject(new scope.Error(String(e)));
          }
        }, function (error) {
          reject(new scope.Error(String(error)));
        });
      });
    };
  }

  
  function exportNative(scope, target, name, channel, mapper) {
    Cu.exportFunction(function () {
      const args = Array.from(arguments);
      const data = mapper ? mapper(args) : (args.length ? args[0] : "");
      return new scope.Promise(function (resolve, reject) {
        sendIpcRequest(channel, data).then(function (result) {
          try {
            resolve(Cu.cloneInto(result, scope));
          } catch (e) {
            reject(new scope.Error(String(e)));
          }
        }, function (error) {
          reject(new scope.Error(String(error)));
        });
      });
    }, target, { defineAs: name });
  }

  
  const PAYLOAD_TAG = "__newtPayload__";
  const BYTES_TAG = "__newtBytes__";

  function encodeValue(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === "string" || typeof value === "number" ||
        typeof value === "boolean") {
      return value;
    }
    const isBytes = value && typeof value === "object" &&
      (Object.prototype.toString.call(value).indexOf("Uint8Array") >= 0 ||
       value.constructor && value.constructor.name === "Uint8Array");
    if (isBytes) {
      const bytes = Cu.cloneInto(value, window);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const result = {};
      result[BYTES_TAG] = btoa(binary);
      return result;
    }
    if (Array.isArray(value)) return value.map(encodeValue);
    if (typeof value === "object") {
      const result = {};
      Object.keys(value).forEach(function (key) {
        result[key] = encodeValue(value[key]);
      });
      return result;
    }
    return String(value);
  }

  function encodePayload(value) {
    const result = {};
    result[PAYLOAD_TAG] = true;
    result.value = encodeValue(value);
    return JSON.stringify(result);
  }

  function decodePayload(raw) {
    if (typeof raw !== "string") return raw;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed[PAYLOAD_TAG]) return parsed.value;
    } catch (e) {
      return raw;
    }
    return raw;
  }

  function toContentValue(value, scope) {
    if (value && typeof value === "object" && !Array.isArray(value) &&
        typeof value[BYTES_TAG] === "string") {
      const binary = atob(value[BYTES_TAG]);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return Cu.cloneInto(bytes, scope);
    }
    if (Array.isArray(value)) {
      const array = Cu.cloneInto([], scope);
      value.forEach(function (item, index) {
        Object.defineProperty(array, String(index), {
          value: toContentValue(item, scope),
          enumerable: true,
          configurable: true,
          writable: true
        });
      });
      return array;
    }
    if (value && typeof value === "object") {
      const object = Cu.cloneInto({}, scope);
      Object.keys(value).forEach(function (key) {
        Object.defineProperty(object, key, {
          value: toContentValue(value[key], scope),
          enumerable: true,
          configurable: true,
          writable: true
        });
      });
      return object;
    }
    return value;
  }

  function freezeDeep(value) {
    if (value && typeof value === "object" && typeof value !== "function") {
      Object.keys(value).forEach(function (key) {
        freezeDeep(value[key]);
      });
      try { Object.freeze(value); } catch (e) {}
    }
    return value;
  }

  function buildExposedValue(scope, descriptor) {
    if (descriptor && typeof descriptor === "object" &&
        !Array.isArray(descriptor) &&
        typeof descriptor.__newtFn === "number") {
      const id = descriptor.__newtFn;
      return Cu.exportFunction(function () {
        const args = Array.from(arguments);
        return new scope.Promise(function (resolve, reject) {
          sendIpcRequest("newt:preloadCall",
                         JSON.stringify([id, encodePayload(args)])).then(
            function (result) {
              try {
                resolve(toContentValue(decodePayload(result), scope));
              } catch (e) {
                reject(new scope.Error(String(e)));
              }
            },
            function (error) {
              reject(new scope.Error(String(error)));
            }
          );
        });
      }, scope);
    }

    if (Array.isArray(descriptor)) {
      const array = Cu.cloneInto([], scope);
      descriptor.forEach(function (value, index) {
        array[index] = buildExposedValue(scope, value);
      });
      return freezeDeep(array);
    }

    if (descriptor && typeof descriptor === "object") {
      const object = Cu.cloneInto({}, scope);
      Object.keys(descriptor).forEach(function (key) {
        Object.defineProperty(object, key, {
          value: buildExposedValue(scope, descriptor[key]),
          enumerable: true,
          configurable: false,
          writable: false
        });
      });
      return freezeDeep(object);
    }

    return descriptor;
  }

  let rendererReadySent = false;
  function notifyRendererReady() {
    if (rendererReadySent) return;
    rendererReadySent = true;
    sendIpcRequest("newt:rendererReady", "").catch(function () {});
  }

  let actionPollStarted = false;
  function startActionPolling() {
    if (actionPollStarted) return;
    actionPollStarted = true;
    setInterval(function () {
      sendIpcRequest("newt:takeWindowAction", "").then(function (raw) {
        if (!raw) return;
        let action;
        try { action = JSON.parse(raw); } catch (e) { return; }
        switch (action.action) {
          case "setTitle":
            document.documentElement.setAttribute("title", String(action.value));
            try { window.title = String(action.value); } catch (e) {  }
            break;
          case "minimize": try { window.minimize(); } catch (e) {  } break;
          case "maximize": try { window.maximize(); } catch (e) {  } break;
          case "close": try { window.close(); } catch (e) {  } break;
          default: break;
        }
      }).catch(function () {});
    }, 200);
  }

  function injectPreloadBridge(scope) {
    let attempts = 0;
    function tryInject() {
      sendIpcRequest("newt:preloadState", "").then(function (state) {
        if (!state && attempts++ < 150) {
          setTimeout(tryInject, 50);
          return;
        }
        if (state) {
          try {
            const exposed = JSON.parse(state);
            Object.keys(exposed).forEach(function (key) {
              Object.defineProperty(scope, key, {
                value: freezeDeep(buildExposedValue(scope, exposed[key])),
                configurable: false,
                writable: false
              });
            });
            notifyRendererReady();
            log("ContextBridge exposed: " + Object.keys(exposed).join(","));
          } catch (e) {
            log("ContextBridge error: " + e);
          }
        }
        startActionPolling();
      }).catch(function () {
        startActionPolling();
      });
    }
    tryInject();
  }

  function injectBridge(webview) {
    let contentWindow;
    let scope;
    try {
      contentWindow = webview.contentWindow;
      if (!contentWindow || !contentWindow.document) return;
      

      

      scope = contentWindow.wrappedJSObject || contentWindow;
      if (scope.__newtBridgeInjected) return;
      scope.__newtBridgeInjected = true;
    } catch (e) {
      return;
    }

    if (getEnv("NEWT_PRELOAD", "")) {
      injectPreloadBridge(scope);
      return;
    }

    try {
      const api = Cu.cloneInto({}, scope);
      Cu.exportFunction(invokeFromContent(scope), api,
                        { defineAs: "invoke" });

      const windowApi = Cu.cloneInto({}, scope);
      Cu.exportFunction(function () {
        try { window.minimize(); } catch (e) { log("minimize: " + e); }
      }, windowApi, { defineAs: "minimize" });
      Cu.exportFunction(function () {
        try { window.maximize(); } catch (e) { log("maximize: " + e); }
      }, windowApi, { defineAs: "maximize" });
      Cu.exportFunction(function () {
        try { window.close(); } catch (e) { log("close: " + e); }
      }, windowApi, { defineAs: "close" });
      Cu.exportFunction(function (title) {
        const value = String(title);
        document.documentElement.setAttribute("title", value);
        try { window.title = value; } catch (e) {  }
      }, windowApi, { defineAs: "setTitle" });

      Object.defineProperty(api, "window", {
        value: freezeDeep(windowApi),
        configurable: false,
        writable: false
      });

      const shellApi = Cu.cloneInto({}, scope);
      exportNative(scope, shellApi, "openExternal", "shell:openExternal",
                   args => String(args[0] || ""));

      const dialogApi = Cu.cloneInto({}, scope);
      exportNative(scope, dialogApi, "openFile", "dialog:openFile");
      exportNative(scope, dialogApi, "saveFile", "dialog:saveFile");

      const fsApi = Cu.cloneInto({}, scope);
      exportNative(scope, fsApi, "readText", "fs:readText",
                   args => String(args[0] || ""));
      exportNative(scope, fsApi, "writeText", "fs:writeText",
                   args => JSON.stringify([String(args[0] || ""),
                                           String(args[1] || "")]));

      for (const [name, ns] of [["shell", shellApi], ["dialog", dialogApi],
                                ["fs", fsApi]]) {
        Object.defineProperty(api, name, {
          value: freezeDeep(ns),
          configurable: false,
          writable: false
        });
      }

      scope.newt = api;

      notifyRendererReady();
      if (getEnv("NEWT_NODE_MODE", "")) startActionPolling();
      log("Bridge injected into " + contentWindow.location.href);
    } catch (e) {
      log("IPC inject error: " + e);
    }
  }

  function attachBridge() {
    const webview = document.getElementById("webview");
    if (!webview || webview.__newtBridgeAttached) return;
    webview.__newtBridgeAttached = true;

    webview.addEventListener("DOMWindowCreated", function () {
      injectBridge(webview);
    }, true);
    webview.addEventListener("load", function () {
      injectBridge(webview);
    }, true);

    try {
      if (webview.contentWindow && webview.contentWindow.document) {
        injectBridge(webview);
      }
    } catch (e) {
      
    }
  }

  
  try {
    applyWindowConfig();
    initIpc();
  } catch (e) {
    dump("[NewtJS FATAL ERROR] " + e + "\n");
  }

  window.addEventListener("load", function () {
    try {
      applyWindowConfig();
      attachBridge();
      loadContent();
    } catch (e) {
      dump("[NewtJS FATAL ERROR] " + e + "\n");
    }
  });
})();
