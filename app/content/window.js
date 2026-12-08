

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
    const customUA = getEnv("NEWT_USER_AGENT", "");
    if (customUA) {
      try { Services.prefs.setStringPref("general.useragent.override", customUA); } catch (e) {}
    }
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

    // Keep the app's own UI document accessible: install the <newt-webview>
    // Install the <newt-webview> bridge once the committed document is
    // resource://newt-app/... (not the initial about:blank).  In multiprocess
    // (e10s) the browser's contentWindow becomes null after remote navigation,
    // so we listen for the document commit via a progress listener and fall
    // back to polling while contentWindow is still alive.
    installWebViewComponentOnReady(webview);
  }

  function installWebViewComponentOnReady(webview) {
    let done = false;
    const listener = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onStateChange(aProgress, aRequest, aFlags, aStatus) {
        if (done) return;
        if (!(aFlags & Ci.nsIWebProgressListener.STATE_STOP)) return;
        let uri = "";
        try {
          uri = webview.currentURI ? String(webview.currentURI.spec) : "";
        } catch (e) {}
        if (!uri || uri === "about:blank") return;
        done = true;
        try {
          webview.removeProgressListener(listener);
        } catch (e) {}
        installWebViewComponent(webview);
      },
      onProgressChange: function () {},
      onLocationChange: function () {},
      onStatusChange: function () {},
      onSecurityChange: function () {},
      onLinkIconChange: function () {},
      onContentBlockingEvent: function () {}
    };
    try {
      webview.addProgressListener(listener, Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT);
    } catch (e) {
      log("Could not add progress listener: " + e);
    }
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

  /*
   * Preload injection.
   *
   * `resource://newt-app` documents live in the parent process, so the legacy
   * `contentWindow.wrappedJSObject` path still works for them.  External
   * (http/https) documents live in a remote content process where
   * `browser.contentWindow` is null.  Those are handled by
   * `chrome://newt/content/frame.js`, loaded into the browser's message
   * manager, which rebuilds the exposed API inside the content process.
   */

  let preloadState = "";
  let preloadStateBusy = false;
  let preloadRetries = 0;
  const frameBrowsers = new Set();

  function broadcastFrameInstall() {
    if (!preloadState) return;
    frameBrowsers.forEach(function (browser) {
      try {
        browser.messageManager.sendAsyncMessage("newt:frameInstall",
                                                 { state: preloadState });
      } catch (e) { /* the browser may be gone */ }
    });
  }

  function ensurePreloadState() {
    if (preloadState || preloadStateBusy) return;
    preloadStateBusy = true;
    sendIpcRequest("newt:preloadState", "").then(function (state) {
      preloadStateBusy = false;
      if (typeof state === "string" && state) {
        preloadState = state;
        broadcastFrameInstall();
        startActionPolling();
        log("Preload API received (" + preloadState.length + " bytes)");
        return;
      }
      if (preloadRetries++ < 200) {
        setTimeout(ensurePreloadState, 50);
      } else {
        startActionPolling();
      }
    }).catch(function () {
      preloadStateBusy = false;
      if (preloadRetries++ < 200) {
        setTimeout(ensurePreloadState, 50);
      } else {
        startActionPolling();
      }
    });
  }

  function setupFrameBridge(browser) {
    if (!browser || browser.__newtFrameBridge) return;
    browser.__newtFrameBridge = true;
    frameBrowsers.add(browser);

    log("setupFrameBridge called for browser");

    let manager = null;
    try { manager = browser.messageManager; } catch (e) { manager = null; }
    if (!manager) return;

    manager.addMessageListener("newt:frameGetState", function () {
      return preloadState || "";
    });

    manager.addMessageListener("newt:frameRequest", function (message) {
      const data = message.data || {};
      if (data.channel === "newt:rendererReady") {
        if (rendererReadySent) return;
        rendererReadySent = true;
      }
      sendIpcRequest(data.channel, data.data).then(function (result) {
        try {
          manager.sendAsyncMessage("newt:frameCallResult",
                                   { id: data.id, ok: true, result: result });
        } catch (e) { /* document is gone */ }
      }, function (error) {
        try {
          manager.sendAsyncMessage("newt:frameCallResult",
                                   { id: data.id, ok: false,
                                     error: String(error) });
        } catch (e) { /* document is gone */ }
      });
    });

    manager.addMessageListener("newt:webviewMessage", function (message) {
      const data = message.data || {};
      if (!data || !data.type) return;

      switch (data.type) {
        case "register":
          if (data.element) {
            // Register from frame script - we have the actual element reference
            const id = registerWebView(data.element);
            if (id >= 0) {
              try {
                manager.sendAsyncMessage("newt:webviewReply", { type: "registered", id: id });
              } catch (e) {}
              const entry = newtWebViews.get(id);
              if (entry) {
                const rect = entry.el.getBoundingClientRect();
                updateWebViewGeometry(id, rect.left, rect.top,
                                      rect.width, rect.height, true);
              }
            }
          } else {
            // Register from frame script (no element reference available cross-process)
            // Create a child browser and track it in newtWebViews with el: null
            const id = data.id || (++newtWebViewSeq);
            const layer = document.getElementById("newt-webview-layer");
            if (layer) {
              const browser = document.createXULElement("browser");
              browser.setAttribute("type", "content");
              browser.setAttribute("maychangeremoteness", "true");
              browser.setAttribute("flex", "1");
              browser.setAttribute("src", "about:blank");
              browser.setAttribute("style",
                "position: absolute; border: 0; background: #ffffff; display: none;");
              layer.appendChild(browser);

              const entry = {
                id: id,
                el: null,
                browser: browser,
                visible: false
              };
              newtWebViews.set(id, entry);
              wireWebViewBrowser(entry);
              updateWebViewState(entry);

              // Apply initial geometry if provided
              if (typeof data.left === "number" && typeof data.top === "number" &&
                  typeof data.width === "number" && typeof data.height === "number") {
                updateWebViewGeometry(id, data.left, data.top, data.width, data.height, data.visible);
              }
            }
            try {
              manager.sendAsyncMessage("newt:webviewReply", { type: "registered", id: id });
            } catch (e) {}
          }
          break;
        case "unregister":
          if (data.id !== undefined && data.id !== null) {
            unregisterWebView(data.id);
          }
          break;
        case "geometry":
          if (data.id !== undefined && data.id !== null) {
            updateWebViewGeometry(data.id, data.left, data.top,
                                  data.width, data.height, data.visible);
          }
          break;
        case "loadURL":
          if (data.id !== undefined && data.id !== null && data.url) {
            invokeWebView(data.id, "loadURL", data.url);
          }
          break;
        case "goBack":
          if (data.id !== undefined && data.id !== null) {
            invokeWebView(data.id, "goBack", "");
          }
          break;
        case "goForward":
          if (data.id !== undefined && data.id !== null) {
            invokeWebView(data.id, "goForward", "");
          }
          break;
        case "reload":
          if (data.id !== undefined && data.id !== null) {
            invokeWebView(data.id, "reload", "");
          }
          break;
        case "stop":
          if (data.id !== undefined && data.id !== null) {
            invokeWebView(data.id, "stop", "");
          }
          break;
        case "rescan":
          // The frame script wants us to rescan - just re-run registration for all
          // <newt-webview> elements in that browser's document.
          try {
            const doc = browser.contentDocument;
            if (doc) {
              const nodes = doc.querySelectorAll("newt-webview");
              for (let i = 0; i < nodes.length; i++) {
                const el = nodes[i];
                if (el.__newtWebViewId === undefined) {
                  const id = registerWebView(el);
                  if (id >= 0) {
                    el.__newtWebViewId = id;
                    const rect = el.getBoundingClientRect();
                    updateWebViewGeometry(id, rect.left, rect.top,
                                          rect.width, rect.height, true);
                  }
                }
              }
            }
          } catch (e) { log("rescan failed: " + e); }
          break;
      }
    });

    try {
      manager.loadFrameScript("chrome://newt/content/frame.js", true);
      log("Frame script attached to browser");
    } catch (e) {
      log("Could not load frame script: " + e);
    }

    const childWebViews = new Map();

    function sendWebViewEvent(id, event, extra) {
      try {
        manager.sendAsyncMessage("Newt:WebViewEvent", Object.assign({ id, event }, extra || {}));
      } catch (e) {}
    }

    function ensureChildBrowser(id) {
      if (childWebViews.has(id)) return childWebViews.get(id);
      const layer = document.getElementById("newt-webview-layer") || document.documentElement;
      const browser = document.createXULElement("browser");
      browser.setAttribute("type", "content");
      browser.setAttribute("remote", "false");
      browser.setAttribute("maychangeremoteness", "false");
      browser.setAttribute("src", "about:blank");
      browser.style.position = "fixed";
      browser.style.zIndex = "10";
      browser.style.border = "0";
      browser.style.backgroundColor = "#1C1815";
      browser.style.display = "none";
      layer.appendChild(browser);

      const entry = { browser };
      childWebViews.set(id, entry);

      const listener = {
        QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
        onStateChange(aProgress, aRequest, aFlags, aStatus) {
          if (aFlags & Ci.nsIWebProgressListener.STATE_STOP) {
            let url = "";
            let title = "";
            try { url = browser.currentURI ? String(browser.currentURI.spec) : ""; } catch (e) {}
            try { title = browser.contentTitle || ""; } catch (e) {}
            sendWebViewEvent(id, "state", {
              url,
              title,
              canGoBack: !!browser.canGoBack,
              canGoForward: !!browser.canGoForward
            });
            if (url && url !== "about:blank") {
              sendWebViewEvent(id, "did-finish-load", { url, title });
            }
          }
        },
        onLocationChange(aProgress, aRequest, aLocation) {
          let url = "";
          try { url = aLocation ? String(aLocation.spec) : (browser.currentURI ? String(browser.currentURI.spec) : ""); } catch (e) {}
          sendWebViewEvent(id, "state", {
            url,
            canGoBack: !!browser.canGoBack,
            canGoForward: !!browser.canGoForward
          });
        },
        onProgressChange() {},
        onStatusChange() {},
        onSecurityChange() {},
        onLinkIconChange() {},
        onContentBlockingEvent() {}
      };
      try {
        browser.addProgressListener(listener, Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT | Ci.nsIWebProgress.NOTIFY_LOCATION);
      } catch (e) {
        log("child browser addProgressListener failed: " + e);
      }

      browser.addEventListener("DOMTitleChanged", function () {
        let title = "";
        try { title = browser.contentTitle || ""; } catch (e) {}
        sendWebViewEvent(id, "state", { title });
      });

      return entry;
    }

    manager.addMessageListener("Newt:WebView", function (message) {
      const data = message.data || {};
      const id = data.id;
      if (id === undefined || id === null) return;
      const action = data.action;

      if (action === "create" || action === "rect") {
        const entry = ensureChildBrowser(id);
        const b = entry.browser;
        if (typeof data.userAgent === "string" && data.userAgent) {
          try { b.customUserAgent = data.userAgent; } catch (e) {}
        }
        if (typeof data.left === "number") b.style.left = Math.round(data.left) + "px";
        if (typeof data.top === "number") b.style.top = Math.round(data.top) + "px";
        if (typeof data.width === "number") b.style.width = Math.max(0, Math.round(data.width)) + "px";
        if (typeof data.height === "number") b.style.height = Math.max(0, Math.round(data.height)) + "px";
        const visible = data.hidden === false && (data.width > 0 && data.height > 0);
        b.style.display = visible ? "block" : "none";
        b.hidden = !visible;
        return;
      }

      const entry = childWebViews.get(id);
      if (!entry) return;
      const b = entry.browser;

      if (action === "loadURL") {
        const url = String(data.url || "");
        if (!url) return;
        try {
          b.fixupAndLoadURIString(url, {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
          });
        } catch (e) {
          log("fixupAndLoadURIString failed: " + e);
          try { b.setAttribute("src", url); } catch (e2) {}
        }
      } else if (action === "goBack") {
        try { if (b.canGoBack) b.goBack(); } catch (e) {}
      } else if (action === "goForward") {
        try { if (b.canGoForward) b.goForward(); } catch (e) {}
      } else if (action === "reload") {
        try { b.reload(); } catch (e) {}
      } else if (action === "stop") {
        try { b.stop(); } catch (e) {}
      } else if (action === "destroy") {
        try { b.remove(); } catch (e) {}
        childWebViews.delete(id);
      }
    });
  }

  function injectBridge(webview) {
    // Always load the frame script for the main browser so <newt-webview>
    // elements in the app page get the bridge installed (even without a
    // user-specified preload).
    log("injectBridge called, NEWT_PRELOAD=" + getEnv("NEWT_PRELOAD", ""));
    setupFrameBridge(webview);
    ensurePreloadState();

    if (getEnv("NEWT_PRELOAD", "")) {
      return;
    }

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

  /*
   * <newt-webview>
   *
   * The app page (resource://newt-app) has no chrome privileges, so it cannot
   * create XUL <browser> elements itself.  This bridge registers every
   * <newt-webview> tag found in the app document, creates a real
   * `<browser type="content" maychangeremoteness="true">` in the privileged
   * overlay layer, keeps its geometry in sync and proxies the navigation API.
   */

  const newtWebViews = new Map();
  let newtWebViewSeq = 0;

  function webViewURL(entry) {
    try {
      const uri = entry.browser.currentURI;
      return uri ? uri.spec : "";
    } catch (e) {
      return "";
    }
  }

  function webViewTitle(entry) {
    try {
      return entry.browser.contentTitle || "";
    } catch (e) {
      return "";
    }
  }

  function webViewNavigation(entry) {
    try { return entry.browser.webNavigation || null; } catch (e) { return null; }
  }

  function webViewCanGoBack(entry) {
    const navigation = webViewNavigation(entry);
    try { return !!(navigation && navigation.canGoBack); } catch (e) { return false; }
  }

  function webViewCanGoForward(entry) {
    const navigation = webViewNavigation(entry);
    try { return !!(navigation && navigation.canGoForward); } catch (e) { return false; }
  }

  function setWebViewAttribute(entry, name, value) {
    try { entry.el.setAttribute(name, String(value)); } catch (e) { /* detached */ }
  }

  function updateWebViewState(entry) {
    setWebViewAttribute(entry, "data-url", webViewURL(entry));
    setWebViewAttribute(entry, "data-title", webViewTitle(entry));
    setWebViewAttribute(entry, "data-can-go-back",
                        webViewCanGoBack(entry) ? "true" : "false");
    setWebViewAttribute(entry, "data-can-go-forward",
                        webViewCanGoForward(entry) ? "true" : "false");
  }

  function fireWebViewEvent(entry, type) {
    if (!entry || !entry.el) return;
    try {
      const doc = entry.el.ownerDocument;
      const event = doc.createEvent("CustomEvent");
      event.initCustomEvent(type, false, false, null);
      entry.el.dispatchEvent(event);
    } catch (e) {
      log("webview event " + type + " failed: " + e);
    }
  }

  function loadWebViewURL(entry, url) {
    const target = String(url || "").trim();
    if (!target) return false;
    let uri;
    try {
      uri = Cc["@mozilla.org/network/io-service;1"]
              .getService(Ci.nsIIOService).newURI(target, null, null);
    } catch (e) {
      log("invalid webview URL: " + e);
      return false;
    }
    const principal = Cc["@mozilla.org/scriptsecuritymanager;1"]
                        .getService(Ci.nsIScriptSecurityManager)
                        .getSystemPrincipal();
    try {
      entry.browser.loadURI(uri, { triggeringPrincipal: principal });
    } catch (e) {
      try {
        entry.browser.webNavigation.loadURI(uri, 0, null, null, null);
      } catch (error) {
        log("webview loadURL failed: " + error);
        return false;
      }
    }
    fireWebViewEvent(entry, "did-start-loading");
    return true;
  }

  function wireWebViewBrowser(entry) {
    const browser = entry.browser;
    browser.addEventListener("loadstart", function () {
      updateWebViewState(entry);
      fireWebViewEvent(entry, "did-start-loading");
    }, true);
    browser.addEventListener("load", function () {
      updateWebViewState(entry);
      fireWebViewEvent(entry, "did-finish-load");
    }, true);
    browser.addEventListener("locationchange", function () {
      updateWebViewState(entry);
      fireWebViewEvent(entry, "did-navigate");
    }, true);
    const onTitle = function () {
      updateWebViewState(entry);
      fireWebViewEvent(entry, "page-title-updated");
    };
    browser.addEventListener("pagetitlechanged", onTitle, true);
    browser.addEventListener("DOMTitleChanged", onTitle, true);
  }

  function registerWebView(element) {
    try {
    const layer = document.getElementById("newt-webview-layer");
    if (!layer) return -1;

    const id = ++newtWebViewSeq;
    const browser = document.createXULElement("browser");
    browser.setAttribute("type", "content");
    browser.setAttribute("remote", "false");
    browser.setAttribute("maychangeremoteness", "false");
    browser.setAttribute("flex", "1");
    browser.setAttribute("src", "about:blank");
    browser.setAttribute("style",
      "position: absolute; border: 0; background: #1C1815; display: none;");
    layer.appendChild(browser);

    const entry = {
      id: id,
      el: element,
      browser: browser,
      visible: false
    };
    newtWebViews.set(id, entry);
    wireWebViewBrowser(entry);
    updateWebViewState(entry);
    return id;
    } catch (err) {
      dump("[NewtJS-ERR] " + err + "\n" + (err.stack || "") + "\n");
      return -1;
    }
  }

  function unregisterWebView(id) {
    const entry = newtWebViews.get(Number(id));
    if (!entry) return;
    newtWebViews.delete(entry.id);
    try { entry.browser.remove(); } catch (e) { /* already detached */ }
  }

  function updateWebViewGeometry(id, left, top, width, height, visible) {
    const entry = newtWebViews.get(Number(id));
    if (!entry) return;
    const browser = entry.browser;
    const leftPx = Math.round(Number(left) || 0);
    const topPx = Math.round(Number(top) || 0);
    const widthPx = Math.round(Number(width) || 0);
    const heightPx = Math.round(Number(height) || 0);
    const show = !!visible && widthPx >= 1 && heightPx >= 1;

    entry.visible = show;
    if (!show) {
      browser.setAttribute("hidden", "true");
      browser.setAttribute("style",
        "position: absolute; border: 0; background: #ffffff; display: none;");
      return;
    }

    browser.removeAttribute("hidden");
    browser.setAttribute("style",
      "position: absolute; border: 0; background: #ffffff; display: block; " +
      "left: " + leftPx + "px; top: " + topPx + "px; " +
      "width: " + widthPx + "px; height: " + heightPx + "px;");
  }

  function invokeWebView(id, method, value) {
    const entry = newtWebViews.get(Number(id));
    if (!entry) return false;
    switch (String(method)) {
      case "loadURL": return loadWebViewURL(entry, value);
      case "goBack":
        try { entry.browser.webNavigation.goBack(); return true; }
        catch (e) { return false; }
      case "goForward":
        try { entry.browser.webNavigation.goForward(); return true; }
        catch (e) { return false; }
      case "reload":
        try { entry.browser.reload(); return true; }
        catch (e) { return false; }
      case "stop":
        try { entry.browser.stop(); return true; }
        catch (e) { return false; }
      case "canGoBack": return webViewCanGoBack(entry);
      case "canGoForward": return webViewCanGoForward(entry);
      case "url": return webViewURL(entry);
      case "title": return webViewTitle(entry);
      default: return false;
    }
  }

  /*
   * <newt-webview> page bridge.
   *
   * The app page runs without chrome privileges, so it cannot create XUL
   * <browser> elements itself.  This bridge is installed into every app page
   * and exposes a `window.__newtWebViewHost` object (register / unregister /
   * update / invoke / report / rescan) implemented on the chrome side.
   *
   * A page-realm script then defines/upgrades the `<newt-webview>` custom
   * element: each instance maps to a real
   * `<browser type="content" maychangeremoteness="true">` created in the
   * privileged overlay layer, kept in sync via page-realm ResizeObserver /
   * MutationObserver / scroll / resize handlers, and exposing
   * loadURL/goBack/goForward/reload/stop plus url/title/src/canGoBack /
   * canGoForward in the page realm.
   */

  function NewtWebViewPageSource() {
    "use strict";
    var register = window.__newtRegister;
    var unregister = window.__newtUnregister;
    var invoke = window.__newtInvoke;
    var update = window.__newtUpdate;
    var rescan = window.__newtRescan;

    if (!register || !invoke || !window.customElements || !window.document) return;

    var doc = window.document;
    var upgraded = new WeakSet ? new WeakSet() : null;

    function markUpgraded(el) {
      if (upgraded) { upgraded.add(el); return; }
      el.__newtWebViewUpgraded = true;
    }
    function isUpgraded(el) {
      if (upgraded) { return upgraded.has(el); }
      return !!el.__newtWebViewUpgraded;
    }

    function upgradeElement(el) {
      if (el.__newtWebViewId !== undefined) {
        // Already registered (e.g. upgraded by the custom element upgrade).
        var r = el.getBoundingClientRect();
        update(el.__newtWebViewId, r.left, r.top, r.width, r.height, true);
        return;
      }
      if (isUpgraded(el)) return;
      markUpgraded(el);

      var id = register(el);
      if (id < 0) return;
      el.__newtWebViewId = id;

      function attr(name) { return el.getAttribute(name) || ""; }

      el.loadURL = function (url) {
        if (el.__newtWebViewId !== undefined) {
          invoke(el.__newtWebViewId, "loadURL", String(url));
        }
      };
      el.goBack = function () {
        if (el.__newtWebViewId !== undefined) invoke(el.__newtWebViewId, "goBack", "");
      };
      el.goForward = function () {
        if (el.__newtWebViewId !== undefined) invoke(el.__newtWebViewId, "goForward", "");
      };
      el.reload = function () {
        if (el.__newtWebViewId !== undefined) invoke(el.__newtWebViewId, "reload", "");
      };
      el.stop = function () {
        if (el.__newtWebViewId !== undefined) invoke(el.__newtWebViewId, "stop", "");
      };

      try {
        Object.defineProperty(el, "src", {
          get: function () { return attr("data-url") || attr("src"); },
          set: function (value) { el.setAttribute("src", String(value)); },
          configurable: true
        });
        Object.defineProperty(el, "url", {
          get: function () { return attr("data-url"); },
          configurable: true
        });
        Object.defineProperty(el, "title", {
          get: function () { return attr("data-title"); },
          configurable: true
        });
        Object.defineProperty(el, "canGoBack", {
          get: function () { return attr("data-can-go-back") === "true"; },
          configurable: true
        });
        Object.defineProperty(el, "canGoForward", {
          get: function () { return attr("data-can-go-forward") === "true"; },
          configurable: true
        });
      } catch (e) {}

      var src = attr("src");
      if (src) el.loadURL(src);
      var r = el.getBoundingClientRect();
      update(el.__newtWebViewId,
             r.left, r.top, r.width, r.height, true);
    }

    function syncAll() {
      try {
        var nodes = doc.querySelectorAll("newt-webview");
        for (var i = 0; i < nodes.length; i++) {
          upgradeElement(nodes[i]);
        }
      } catch (e) {}
    }

    class NewtWebView extends HTMLElement {
      constructor() {
        super();
        this.__id = null;
        this.__raf = null;
      }

      static get observedAttributes() {
        return ["src", "hidden", "style", "class"];
      }

      connectedCallback() {
        if (this.__id === null) {
          this.__id = register(this);
          var src = this.getAttribute("src");
          if (src) this.loadURL(src);
        }
        this.__scheduleSync();
      }

      disconnectedCallback() {
        if (this.__raf) {
          cancelAnimationFrame(this.__raf);
          this.__raf = null;
        }
        var id = this.__id;
        this.__id = null;
        if (id !== null) unregister(id);
      }

      attributeChangedCallback(name, oldValue, newValue) {
        if (name === "src" && newValue && newValue !== oldValue) {
          this.loadURL(newValue);
        } else {
          this.__scheduleSync();
        }
      }

      __scheduleSync() {
        if (this.__raf !== null) return;
        var self = this;
        this.__raf = requestAnimationFrame(function () {
          self.__raf = null;
          self.__sync();
        });
      }

      __sync() {
        if (this.__id === null) return;
        var rect = this.getBoundingClientRect();
        var style = window.getComputedStyle(this);
        var visible = !this.hidden &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          rect.width >= 1 && rect.height >= 1 &&
          rect.bottom > 0 && rect.right > 0 &&
          rect.top < window.innerHeight && rect.left < window.innerWidth;
        update(this.__id, rect.left, rect.top,
               rect.width, rect.height, visible);
      }
    }

    try {
      window.customElements.define("newt-webview", NewtWebView);
    } catch (e) {}

    syncAll();
    rescan();

    var schedule = function () { rescan(); };
    try {
      if (window.MutationObserver) {
        new MutationObserver(schedule).observe(doc.documentElement, {
          childList: true, subtree: true, attributes: true,
          attributeFilter: ["hidden", "style", "class", "src"]
        });
      }
    } catch (e) {}
    try {
      if (window.ResizeObserver) {
        new ResizeObserver(schedule).observe(doc.documentElement);
      }
    } catch (e) {}
    try {
      window.addEventListener("scroll", schedule, true);
      window.addEventListener("resize", schedule);
    } catch (e) {}
  }

  function installWebViewComponent(webview) {
    try {
    let contentWindow;
    let scope;
    try {
      contentWindow = webview.contentWindow;
      if (!contentWindow || !contentWindow.document) return;
      scope = contentWindow.wrappedJSObject || contentWindow;
    } catch (e) {
      return;
    }
    if (!scope) return;

    // Export the chrome bridge unconditionally (Cu.exportFunction is idempotent
    // for the same defineAs).  The page script below is also idempotent thanks
    // to its own __newtWebViewId / upgraded guards, so re-injecting it on every
    // document load is safe.
    const host = Cu.cloneInto({}, scope);
    Cu.exportFunction(registerWebView, scope, { defineAs: "__newtRegister" });
    Cu.exportFunction(unregisterWebView, scope, { defineAs: "__newtUnregister" });
    Cu.exportFunction(updateWebViewGeometry, scope, { defineAs: "__newtUpdate" });
    Cu.exportFunction(invokeWebView, scope, { defineAs: "__newtInvoke" });
    Cu.exportFunction(function () {
      try {
        const doc = contentWindow.document;
        const nodes = doc.querySelectorAll("newt-webview");
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i];
          if (el.__newtWebViewId === undefined) {
            const id = registerWebView(el);
            if (id >= 0) el.__newtWebViewId = id;
          }
          const id = el.__newtWebViewId;
          if (id !== undefined && id !== null) {
            const rect = el.getBoundingClientRect();
            updateWebViewGeometry(id, rect.left, rect.top,
                                  rect.width, rect.height, true);
          }
        }
        newtWebViews.forEach(function (entry, id) {
          let connected = false;
          try { connected = !!entry.el.isConnected; } catch (e) { }
          if (!connected) unregisterWebView(id);
        });
      } catch (e) { log("rescan error: " + e); }
    }, scope, { defineAs: "__newtRescan" });
    Cu.exportFunction(function (message) {
      log("webview page: " + String(message));
    }, scope, { defineAs: "__newtReport" });

    scope.__newtWebViewHost = host;

    try {
      const isRemote = webview.isRemoteBrowser;
      const cwNull = !contentWindow;
      log("installWebViewComponent isRemoteBrowser=" + isRemote +
          " contentWindowNull=" + cwNull);
    } catch (e) {
      log("installWebViewComponent remoteness check failed: " + e);
    }

    log("WebView API exported to page scope register=" + typeof scope.__newtRegister +
        " invoke=" + typeof scope.__newtInvoke + " report=" + typeof scope.__newtReport +
        " contentWindow=" + typeof contentWindow.__newtRegister);

    try {
      const doc = contentWindow.document;
      const script = doc.createElement("script");
      script.type = "application/javascript";
      script.textContent = "(" + NewtWebViewPageSource.toString() + ")();";
      (doc.documentElement || doc.body || doc).appendChild(script);
      script.remove();
      log("WebView page script injected");
      try {
        const nodes = doc.querySelectorAll("newt-webview");
        log("page el count=" + nodes.length + " docURL=" + (doc && doc.documentURI ? String(doc.documentURI) : "?"));
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i];
          log("page el " + i + " id=" + el.__newtWebViewId +
              " loadURL=" + typeof el.loadURL +
              " upgraded=" + el.__newtWebViewUpgraded);
        }
      } catch (e) {
        log("page el inspect failed: " + e);
      }
    } catch (e) {
      log("Could not inject WebView page script: " + e);
    }
    } catch (err) {
      dump("[NewtJS-ERR] " + err + "\n" + (err.stack || "") + "\n");
    }
  }

  function attachBridge() {
    log("attachBridge called");
    const webview = document.getElementById("webview");
    log("attachBridge webview=" + !!webview);
    if (!webview || webview.__newtBridgeAttached) return;
    webview.__newtBridgeAttached = true;
    log("attachBridge proceeding");
    setupFrameBridge(webview);

    webview.addEventListener("DOMWindowCreated", function () {
      injectBridge(webview);
      installWebViewComponent(webview);
    }, true);
    webview.addEventListener("load", function () {
      injectBridge(webview);
      installWebViewComponent(webview);
    }, true);

    try {
      if (webview.contentWindow && webview.contentWindow.document) {
        injectBridge(webview);
        installWebViewComponent(webview);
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
