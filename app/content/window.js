dump("[NewtJS-PARSE] window.js parsing started\n");

dump("[NewtJS-PARSE] About to start IIFE\n");

(function () {
  "use strict";

  dump("[NewtJS-IIFE] IIFE started\n");

  const Cc = Components.classes;
  const Ci = Components.interfaces;
  const Cu = Components.utils;

  dump("[NewtJS-IIFE] Components loaded\n");

  function log(message) {
    dump("[NewtJS] " + message + "\n");
  }

  dump("[NewtJS-IIFE] log function defined\n");

  let preloadState = "";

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
    log("webview element found, isRemoteBrowser=" + webview.isRemoteBrowser);
    webview.setAttribute("src", url);
    log("src set to " + url);

    installWebViewComponentOnReady(webview);
  }

  function installWebViewComponentOnReady(webview) {
    let done = false;
    let initPending = false;
    let lastInitURL = "";
    let retryRound = 0;
    let progressListener = null;
    const readyEvents = ["XULFrameLoaderCreated", "remote-browser-shown"];

    function removeProgressListener() {
      try {
        if (progressListener) webview.removeProgressListener(progressListener);
      } catch (e) {}
      progressListener = null;
      readyEvents.forEach(function (name) {
        try { webview.removeEventListener(name, onHostReady, true); } catch (e) {}
      });
    }

    function sendInitForCurrentDocument(reason, uri) {
      if (done || initPending) return;
      const currentURL = uri || (function () {
        try { return String(webview.currentURI && webview.currentURI.spec || ""); }
        catch (e) { return ""; }
      })();
      if (!currentURL || currentURL === "about:blank" ||
          currentURL.indexOf("resource://newt-app/") !== 0) return;

      const hostEntry = hostBridges.get(webview);
      if (!hostEntry) {
        log("Cannot initialize app document: host bridge entry missing url=" + currentURL);
        return;
      }

      if (lastInitURL !== currentURL) retryRound = 0;
      initPending = true;
      lastInitURL = currentURL;
      logProcessSnapshot(webview, "INIT SEND " + reason + " round=" + retryRound);

      sendFrameMessageWithRetry(hostEntry, "newt:init", {
        preloadState: preloadState || "",
        reason: reason,
        committedURL: currentURL
      }, {
        label: "newt:init " + reason,
        delays: [50, 100, 200, 350, 500, 750, 1000, 1500],
        onComplete: function (sent, detail) {
          initPending = false;
          if (sent) {
            done = true;
            log("App document init message accepted; hostId=" + hostEntry.id +
                " url=" + currentURL + " attempts=" + detail.attempts);
            removeProgressListener();
            installWebViewComponent(webview);
          } else {
            log("App document init message still unavailable; hostId=" + hostEntry.id +
                " url=" + currentURL + " attempts=" + detail.attempts +
                " retryRound=" + retryRound);
            // A frame-loader event is not guaranteed after every failed send.
            // Run a small number of additional bounded retry rounds so a
            // transient uninitialized MessageManager can recover on its own.
            if (!done && retryRound < 2) {
              retryRound++;
              const nextRound = retryRound;
              setTimeout(function () {
                if (!done && !initPending && lastInitURL === currentURL) {
                  sendInitForCurrentDocument("retry-round-" + nextRound, currentURL);
                }
              }, 250 * nextRound);
            } else if (retryRound >= 2) {
              log("App document init retry rounds exhausted hostId=" + hostEntry.id +
                  " url=" + currentURL);
            }
          }
        }
      });
    }

    function onHostReady(event) {
      if (done) return;
      const eventType = event && event.type ? event.type : "host-ready";
      let uri = "";
      try { uri = String(webview.currentURI && webview.currentURI.spec || ""); } catch (e) {}
      log("Host frame event=" + eventType + " uri=" + uri);
      logProcessSnapshot(webview, "EVENT " + eventType);
      sendInitForCurrentDocument("browser-event-" + eventType, uri);
    }

    progressListener = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onStateChange(aProgress, aRequest, aFlags, aStatus) {
        if (done || !(aFlags & Ci.nsIWebProgressListener.STATE_STOP)) return;
        let uri = "";
        try {
          uri = webview.currentURI ? String(webview.currentURI.spec) : "";
        } catch (e) { log("currentURI error: " + e); }
        log("installWebViewComponentOnReady STATE_STOP uri=" + uri);
        logProcessSnapshot(webview, "STATE_STOP");
        if (!uri || uri === "about:blank") return;

        if (uri.indexOf("resource://newt-app/") === 0) {
          sendInitForCurrentDocument("parent-state-stop", uri);
          return;
        }

        // Non-app documents are not eligible for the privileged page bridge.
        // Keep the host listeners installed, but stop waiting for this document.
        done = true;
        removeProgressListener();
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
      webview.addProgressListener(progressListener, Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT);
      log("installWebViewComponentOnReady progress listener added");
    } catch (e) {
      log("Could not add progress listener: " + e);
    }

    readyEvents.forEach(function (name) {
      try { webview.addEventListener(name, onHostReady, true); }
      catch (e) { log("Could not listen for " + name + ": " + e); }
    });

    // Fallback retries are bounded. A failed send does not mark the listener
    // complete; the browser-ready events or this fallback may try again.
    setTimeout(function () {
      if (done) return;
      log("installWebViewComponentOnReady timeout fallback");
      logProcessSnapshot(webview, "TIMEOUT FALLBACK");
      sendInitForCurrentDocument("timeout-fallback");
      installWebViewComponent(webview);
    }, 3000);
  }

  // ============================================================
  // IPC (Node.js main process communication)
  // ============================================================

  let ipcOutput = null;
  let ipcBuffer = "";
  let nextRequestId = 1;
  const pendingRequests = new Map();
  const ipcHandlers = new Map();

  function decodeArgs(raw) {
    if (!raw) return [];
    const decoded = decodePayload(raw);
    return Array.isArray(decoded) ? decoded : [decoded];
  }

  function sendIpcResponse(id, channel, result, error) {
    const payload = JSON.stringify({
      id: id,
      channel: channel,
      ok: error === undefined,
      result: error === undefined ? encodePayload(result) : undefined,
      error: error || undefined
    }) + "\n";
    if (ipcOutput) {
      try {
        ipcOutput.write(payload, payload.length);
        ipcOutput.flush();
      } catch (e) {
        log("IPC send error: " + e);
      }
    }
  }

  async function handleIpcRequest(message) {
    const { id, channel, data } = message;
    try {
      const handler = ipcHandlers.get(channel);
      if (!handler) throw new Error('No ipcMain handler for "' + channel + '"');
      const args = decodeArgs(data);
      const event = {
        sender: null,
        reply: function (channelName, value) {
          sendIpcResponse(id, channelName, value);
        }
      };
      const result = await handler(event, ...args);
      sendIpcResponse(id, null, result);
    } catch (error) {
      sendIpcResponse(id, null, null, String(error && error.message ? error.message : error));
    }
  }

  function handleIpcResponse(line) {
    let response;
    try {
      response = JSON.parse(line);
    } catch (e) {
      log("Invalid IPC response: " + line);
      return;
    }

    const pending = pendingRequests.get(response.id);

    if (response.ok !== undefined) {
      if (!pending) return;
      pendingRequests.delete(response.id);
      if (response.ok) {
        pending.resolve(response.result);
      } else {
        pending.reject(response.error || "IPC request failed");
      }
      return;
    }

    if (response.channel && typeof response.channel === "string") {
      handleIpcRequest(response);
      return;
    }
  }

  // IPC handlers for main process communication.
  // Prefer the first <newt-webview>; fall back to the host browser only when
  // the page has not created any child webview yet.
  ipcHandlers.set("nav:go", async function (event, url) {
    let target = String(url || "").trim();
    if (target && !/^[a-z][a-z0-9+.-]*:/i.test(target)) target = "https://" + target;
    if (!target) return true;
    const entry = getPrimaryWebView();
    if (!entry) throw new Error("No webview available");
    return invokeWebView(entry.id, "loadURL", target);
  });

  ipcHandlers.set("nav:back", async function () {
    const entry = getPrimaryWebView();
    if (!entry) throw new Error("No webview available");
    return invokeWebView(entry.id, "goBack", "");
  });

  ipcHandlers.set("nav:forward", async function () {
    const entry = getPrimaryWebView();
    if (!entry) throw new Error("No webview available");
    return invokeWebView(entry.id, "goForward", "");
  });

  ipcHandlers.set("nav:reload", async function () {
    const entry = getPrimaryWebView();
    if (!entry) throw new Error("No webview available");
    return invokeWebView(entry.id, "reload", "");
  });

  ipcHandlers.set("nav:tab", async function () {
    return true;
  });

  ipcHandlers.set("nav:bounds", async function (event, bounds) {
    newtWebViews.forEach(function (entry) {
      if (!entry.isHost) {
        updateWebViewGeometry(entry.id, bounds.x, bounds.y, bounds.width, bounds.height, true);
      }
    });
    return true;
  });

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

  // ============================================================
  // Payload encoding/decoding
  // ============================================================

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

  // ============================================================
  // Native views (WebContentsView) - use native browser directly
  // ============================================================

  const nativeViews = new Map();

  function emitViewEvent(id, event, extra) {
    try {
      sendIpcRequest("newt:viewEvent", JSON.stringify(Object.assign({ id: id, event: event }, extra || {}))).catch(function () {});
    } catch (e) {}
  }

  function applyViewBounds(browser, bounds) {
    if (!bounds) return;
    if (typeof bounds.x === "number") browser.style.left = Math.round(bounds.x) + "px";
    if (typeof bounds.y === "number") browser.style.top = Math.round(bounds.y) + "px";
    if (typeof bounds.width === "number") browser.style.width = Math.max(0, Math.round(bounds.width)) + "px";
    if (typeof bounds.height === "number") browser.style.height = Math.max(0, Math.round(bounds.height)) + "px";
  }

  function applyViewVisible(browser, visible, bounds) {
    const w = bounds ? (Number(bounds.width) || 0) : parseFloat(browser.style.width || "0");
    const h = bounds ? (Number(bounds.height) || 0) : parseFloat(browser.style.height || "0");
    const show = !!visible && w > 0 && h > 0;
    browser.style.display = show ? "flex" : "none";
    browser.hidden = !show;
  }

  function createNativeView(action) {
    const id = Number(action.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error("Invalid native WebContentsView id: " + action.id);
    }
    const key = nodeViewKey(id);
    if (!key) throw new Error("Could not create native view key for id " + id);
    if (nativeViews.has(key)) return nativeViews.get(key);

    const layer = document.getElementById("newt-webview-layer") || document.documentElement;
    if (!layer) throw new Error("Could not find a parent layer for native WebContentsView");

    const browser = document.createXULElement("browser");
    const entry = {
      id: id,
      key: key,
      kind: "node",
      browser: browser,
      bounds: action.bounds || { x: 0, y: 0, width: 0, height: 0 },
      visible: action.visible !== false,
      progressListener: null,
      titleListener: null
    };

    try {
      browser.setAttribute("type", "content");
      browser.setAttribute("remote", "true");
      browser.setAttribute("maychangeremoteness", "true");
      browser.setAttribute("src", "about:blank");
      browser.style.position = "absolute";
      browser.style.zIndex = "10";
      browser.style.border = "0";
      browser.style.backgroundColor = "#1C1815";
      browser.style.pointerEvents = "auto";

      if (typeof action.userAgent === "string" && action.userAgent) {
        try {
          browser.customUserAgent = action.userAgent;
        } catch (error) {
          throw new Error("Could not set native view User-Agent: " + error);
        }
      }

      applyViewBounds(browser, entry.bounds);
      applyViewVisible(browser, entry.visible, entry.bounds);
      layer.appendChild(browser);
      nativeViews.set(key, entry);

      const listener = {
        QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
        onStateChange(aProgress, aRequest, aFlags, aStatus) {
          let url = "";
          let title = "";
          try { url = browser.currentURI ? String(browser.currentURI.spec) : ""; } catch (e) {}
          try { title = browser.contentTitle || ""; } catch (e) {}
          const state = {
            url: url,
            title: title,
            canGoBack: !!browser.canGoBack,
            canGoForward: !!browser.canGoForward
          };
          if (aFlags & Ci.nsIWebProgressListener.STATE_START) {
            emitViewEvent(id, "did-start-loading", state);
          }
          if (aFlags & Ci.nsIWebProgressListener.STATE_STOP) {
            emitViewEvent(id, "did-finish-load", state);
          }
        },
        onLocationChange(aProgress, aRequest, aLocation) {
          let url = "";
          try {
            url = aLocation ? String(aLocation.spec) :
              (browser.currentURI ? String(browser.currentURI.spec) : "");
          } catch (e) {}
          if (!url || url === "about:blank") return;
          emitViewEvent(id, "did-navigate", {
            url: url,
            title: browser.contentTitle || "",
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
      entry.progressListener = listener;
      try {
        browser.addProgressListener(listener,
          Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT | Ci.nsIWebProgress.NOTIFY_LOCATION);
      } catch (error) {
        // The browser exists even if progress notifications are unavailable.
        log("nativeView addProgressListener failed: " + error);
      }

      entry.titleListener = function () {
        let title = "";
        try { title = browser.contentTitle || ""; } catch (e) {}
        emitViewEvent(id, "page-title-updated", { title: title });
      };
      try {
        browser.addEventListener("DOMTitleChanged", entry.titleListener);
      } catch (error) {
        log("nativeView DOMTitleChanged listener failed: " + error);
      }

      log("Created native view key=" + key + " id=" + id);
      return entry;
    } catch (error) {
      nativeViews.delete(key);
      try {
        if (browser.parentNode) browser.parentNode.removeChild(browser);
      } catch (removeError) {
        log("nativeView rollback failed id=" + id + ": " + removeError);
      }
      throw new Error("view:create failed for id " + id + ": " +
        String(error && error.message ? error.message : error));
    }
  }

  function executeNativeViewAction(action) {
    const id = Number(action.id);
    const key = nodeViewKey(id);

    switch (action.action) {
      case "view:create":
        return createNativeView(action) ? true : false;

      case "view:setBounds": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        if (!action.bounds || typeof action.bounds !== "object") {
          throw new Error("view:setBounds requires a bounds object");
        }
        entry.bounds = {
          x: Number(action.bounds.x) || 0,
          y: Number(action.bounds.y) || 0,
          width: Math.max(0, Number(action.bounds.width) || 0),
          height: Math.max(0, Number(action.bounds.height) || 0)
        };
        applyViewBounds(entry.browser, entry.bounds);
        applyViewVisible(entry.browser, entry.visible, entry.bounds);
        return true;
      }

      case "view:setVisible": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        entry.visible = !!action.visible;
        applyViewVisible(entry.browser, entry.visible, entry.bounds);
        return entry.visible;
      }

      case "view:loadURL": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        const url = String(action.url || "").trim();
        if (!url) throw new Error("view:loadURL requires a non-empty URL");
        if (typeof entry.browser.fixupAndLoadURIString === "function") {
          try {
            entry.browser.fixupAndLoadURIString(url, {
              triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
            });
          } catch (loadError) {
            // Preserve the existing src fallback when the privileged loader
            // exists but rejects this particular navigation.
            entry.browser.setAttribute("src", url);
          }
        } else {
          entry.browser.setAttribute("src", url);
        }
        return true;
      }

      case "view:goBack": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        if (!entry.browser.canGoBack) return false;
        if (typeof entry.browser.goBack !== "function") {
          throw new Error("Native browser does not support goBack()");
        }
        entry.browser.goBack();
        return true;
      }

      case "view:goForward": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        if (!entry.browser.canGoForward) return false;
        if (typeof entry.browser.goForward !== "function") {
          throw new Error("Native browser does not support goForward()");
        }
        entry.browser.goForward();
        return true;
      }

      case "view:reload": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        if (typeof entry.browser.reload !== "function") {
          throw new Error("Native browser does not support reload()");
        }
        entry.browser.reload();
        return true;
      }

      case "view:stop": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        if (typeof entry.browser.stop !== "function") {
          throw new Error("Native browser does not support stop()");
        }
        entry.browser.stop();
        return true;
      }

      case "view:setUserAgent": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        if (typeof action.userAgent !== "string") {
          throw new Error("view:setUserAgent requires a string");
        }
        try {
          entry.browser.customUserAgent = action.userAgent;
        } catch (error) {
          throw new Error("Could not set native view User-Agent: " + error);
        }
        return true;
      }

      case "view:destroy": {
        const entry = key ? nativeViews.get(key) : null;
        // Destroy is intentionally idempotent so a cleanup after a timeout is safe.
        if (!entry) return true;
        try {
          if (entry.progressListener) {
            entry.browser.removeProgressListener(entry.progressListener);
          }
        } catch (error) {
          log("nativeView removeProgressListener failed id=" + id + ": " + error);
        }
        try {
          if (entry.titleListener) {
            entry.browser.removeEventListener("DOMTitleChanged", entry.titleListener);
          }
        } catch (error) {
          log("nativeView remove title listener failed id=" + id + ": " + error);
        }
        if (entry.browser.parentNode) {
          entry.browser.parentNode.removeChild(entry.browser);
        }
        nativeViews.delete(key);
        log("Destroyed native view key=" + key + " id=" + id);
        return true;
      }

      default:
        throw new Error("Unknown native view action: " + action.action);
    }
  }

  async function reportViewActionResult(action, ok, result, error) {
    if (!action || typeof action.actionId !== "string" || !action.actionId) return;
    const response = {
      actionId: action.actionId,
      ok: !!ok
    };
    if (ok) response.result = result === undefined ? true : result;
    else response.error = String(error && error.message ? error.message : error);

    try {
      await sendIpcRequest("newt:viewActionResult", JSON.stringify(response));
    } catch (sendError) {
      log("Could not report view action result actionId=" + action.actionId +
          ": " + sendError);
    }
  }

  async function handleWindowAction(action) {
    if (!action || typeof action !== "object") {
      throw new Error("Invalid window action payload");
    }
    log("handleWindowAction: " + action.action + (action.id ? " id=" + action.id : "") +
        (String(action.action || "").indexOf("view:") === 0 && action.id
          ? " key=" + nodeViewKey(action.id) : ""));

    if (typeof action.action === "string" && action.action.indexOf("view:") === 0) {
      try {
        const expiresAt = Number(action.expiresAt);
        if (Number.isFinite(expiresAt) && expiresAt > 0 && Date.now() > expiresAt) {
          throw new Error("View action expired before execution");
        }
        const result = executeNativeViewAction(action);
        await reportViewActionResult(action, true, result);
      } catch (error) {
        log("Native view action failed action=" + action.action +
            " id=" + action.id + " actionId=" + String(action.actionId || "") +
            ": " + error);
        await reportViewActionResult(action, false, null, error);
      }
      return;
    }

    switch (action.action) {
      case "setTitle":
        document.documentElement.setAttribute("title", String(action.value));
        try { window.title = String(action.value); } catch (e) {}
        break;
      case "minimize":
        try { window.minimize(); } catch (e) { log("minimize failed: " + e); }
        break;
      case "maximize":
        try { window.maximize(); } catch (e) { log("maximize failed: " + e); }
        break;
      case "close":
        try { window.close(); } catch (e) { log("close failed: " + e); }
        break;
      case "app:setUserAgentFallback":
        if (typeof action.userAgent === "string" && action.userAgent) {
          try {
            Services.prefs.setStringPref("general.useragent.override", action.userAgent);
          } catch (e) {
            log("Could not set fallback User-Agent: " + e);
          }
        }
        break;
      default:
        log("Unknown window action: " + String(action.action));
        break;
    }
  }

  let actionPollStarted = false;
  function startActionPolling() {
    if (actionPollStarted) return;
    actionPollStarted = true;
    let pollInFlight = false;

    function pollNext() {
      if (pollInFlight) return;
      pollInFlight = true;
      let nextDelay = 30;

      sendIpcRequest("newt:takeWindowAction", "").then(async function (raw) {
        if (!raw) return;
        nextDelay = 0;
        let action;
        try {
          action = JSON.parse(raw);
        } catch (error) {
          log("Invalid queued window action: " + error);
          nextDelay = 30;
          return;
        }
        await handleWindowAction(action);
      }).catch(function (error) {
        log("Window action polling failed: " + error);
        nextDelay = 250;
      }).finally(function () {
        pollInFlight = false;
        setTimeout(pollNext, nextDelay);
      });
    }

    pollNext();
  }

  // ============================================================
  // <newt-webview> Parent <-> Content bridge
  // ============================================================

  // newtWebViews stores the remote host browsers and DOM-created child
  // browsers under host:<id> and dom:<id> keys. Node WebContentsView instances
  // live separately in nativeViews under node:<id> keys.
  const newtWebViews = new Map();
  const hostBridges = new WeakMap();
  const webViewElementMap = new Map();
  const overlaySync = new WeakMap();
  let hostBridgeSeq = 0;
  let domWebViewSeq = 0;

  function webViewElementKey(hostId, elementId) {
    return String(hostId) + ":" + String(elementId);
  }

  // IDs coming from Node/WebContentsView and IDs belonging to DOM custom
  // elements are deliberately kept in different namespaces. Keep the public
  // numeric ID for the Node API, but never use it as a shared Map key.
  function nodeViewKey(id) {
    const numericId = Number(id);
    return Number.isFinite(numericId) && numericId !== 0
      ? "node:" + String(numericId)
      : null;
  }

  function hostViewKey(id) {
    const numericId = Number(id);
    return Number.isFinite(numericId) && numericId > 0
      ? "host:" + String(numericId)
      : null;
  }

  function domViewKey(id) {
    if (typeof id === "string" && id.indexOf("dom:") === 0) return id;
    const numericId = Number(id);
    return Number.isFinite(numericId) && numericId > 0
      ? "dom:" + String(numericId)
      : null;
  }

  function finiteNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function webViewURL(entry) {
    try {
      const uri = entry.browser.currentURI;
      return uri ? String(uri.spec) : "";
    } catch (e) {
      return "";
    }
  }

  function webViewTitle(entry) {
    try {
      return String(entry.browser.contentTitle || "");
    } catch (e) {
      return "";
    }
  }

  function webViewNavigation(entry) {
    try {
      if (entry.browser.webNavigation) return entry.browser.webNavigation;
    } catch (e) {}
    try {
      return entry.browser.QueryInterface(Ci.nsIInterfaceRequestor)
        .getInterface(Ci.nsIWebNavigation);
    } catch (e) {
      return null;
    }
  }

  function webViewCanGoBack(entry) {
    const navigation = webViewNavigation(entry);
    try { return !!(navigation && navigation.canGoBack); } catch (e) { return false; }
  }

  function webViewCanGoForward(entry) {
    const navigation = webViewNavigation(entry);
    try { return !!(navigation && navigation.canGoForward); } catch (e) { return false; }
  }

  function getWebViewState(entry) {
    return {
      url: webViewURL(entry),
      title: webViewTitle(entry),
      canGoBack: webViewCanGoBack(entry),
      canGoForward: webViewCanGoForward(entry)
    };
  }

  function setWebViewAttribute(entry, name, value) {
    if (!entry || !entry.el) return;
    try { entry.el.setAttribute(name, String(value)); } catch (e) { /* detached element */ }
  }

  function updateWebViewState(entry) {
    const state = getWebViewState(entry);
    if (entry && entry.el) {
      setWebViewAttribute(entry, "data-url", state.url);
      setWebViewAttribute(entry, "data-title", state.title);
      setWebViewAttribute(entry, "data-can-go-back", state.canGoBack);
      setWebViewAttribute(entry, "data-can-go-forward", state.canGoForward);
    }
    return state;
  }

  function fireWebViewEvent(entry, type, detail) {
    if (!entry || !entry.el) return;
    try {
      const doc = entry.el.ownerDocument;
      const event = new doc.defaultView.CustomEvent(type, {
        bubbles: false,
        cancelable: false,
        detail: detail || getWebViewState(entry)
      });
      entry.el.dispatchEvent(event);
    } catch (e) {
      log("webview event " + type + " failed: " + e);
    }
  }

  function logProcessSnapshot(browser, stage) {
    const info = {
      stage: String(stage || "snapshot"),
      uri: "",
      browsingContextId: null,
      osPid: null,
      windowRemoteType: null,
      managerRemoteType: null,
      hasProcessMessageManager: false,
      isRemoteBrowser: null
    };

    try { info.uri = String(browser.currentURI && browser.currentURI.spec || ""); } catch (e) {}
    try { info.isRemoteBrowser = !!browser.isRemoteBrowser; } catch (e) {}

    let manager = null;
    try { manager = browser.messageManager; } catch (e) {}
    try {
      if (manager) {
        info.managerRemoteType = String(manager.remoteType || "") || null;
        info.hasProcessMessageManager = !!manager.processMessageManager;
      }
    } catch (e) {}

    try {
      const bc = browser.browsingContext;
      if (bc) {
        info.browsingContextId = Number(bc.id);
        const wg = bc.currentWindowGlobal;
        if (wg) {
          try { info.osPid = Number(wg.osPid); } catch (e) {}
          try { info.windowRemoteType = String(wg.remoteType || "") || null; } catch (e) {}
        }
      }
    } catch (e) {}

    log("[PROCESS] " + JSON.stringify(info));
    return info;
  }

  function getCurrentHostManager(hostEntry) {
    if (!hostEntry || !hostEntry.browser) return null;

    let currentManager = null;
    try { currentManager = hostEntry.browser.messageManager; } catch (e) {
      log("Could not reacquire browser.messageManager for hostId=" + hostEntry.id + ": " + e);
    }
    if (!currentManager) return hostEntry.manager || null;

    if (currentManager !== hostEntry.manager) {
      log("Browser messageManager identity changed for hostId=" + hostEntry.id +
          "; rebinding listeners and delayed frame script");
      hostEntry.manager = currentManager;
      setupRemoteBrowserListeners(currentManager, hostEntry.id);
      if (hostEntry.frameScriptLoaded) {
        try {
          currentManager.loadFrameScript("resource://newt-frame/frame.js", true);
          log("Delayed frame script loaded on replacement messageManager hostId=" + hostEntry.id);
        } catch (e) {
          log("Could not load frame script on replacement messageManager: " + e);
        }
      }
    }

    return currentManager;
  }

  function sendFrameMessage(hostEntry, name, data) {
    if (!hostEntry) return false;
    const manager = getCurrentHostManager(hostEntry);
    if (!manager) {
      log("sendFrameMessage " + name + " has no active messageManager hostId=" + hostEntry.id);
      logProcessSnapshot(hostEntry.browser, "SEND FAILED " + name + " NO MANAGER");
      return false;
    }
    try {
      manager.sendAsyncMessage(name, Object.assign({ hostId: hostEntry.id }, data || {}));
      return true;
    } catch (e) {
      let result = "";
      try { result = " result=0x" + Number(e.result).toString(16); } catch (ignored) {}
      log("sendFrameMessage " + name + " failed hostId=" + hostEntry.id +
          result + ": " + e);
      logProcessSnapshot(hostEntry.browser, "SEND FAILED " + name);
      return false;
    }
  }

  function sendFrameMessageWithRetry(hostEntry, name, data, options) {
    const opts = options || {};
    const delays = Array.isArray(opts.delays) ? opts.delays.slice() :
      [50, 100, 200, 400, 800, 1200];
    let attempts = 0;
    let completed = false;

    function finish(sent) {
      if (completed) return;
      completed = true;
      if (typeof opts.onComplete === "function") {
        try { opts.onComplete(sent, { attempts: attempts, label: opts.label || name }); }
        catch (e) { log("sendFrameMessageWithRetry completion callback failed: " + e); }
      }
    }

    function attempt() {
      if (completed) return;
      attempts++;
      if (sendFrameMessage(hostEntry, name, data)) {
        if (attempts > 1) {
          log("sendFrameMessage retry succeeded label=" + (opts.label || name) +
              " hostId=" + hostEntry.id + " attempt=" + attempts);
        }
        finish(true);
        return;
      }

      if (attempts > delays.length) {
        log("sendFrameMessage retries exhausted label=" + (opts.label || name) +
            " hostId=" + hostEntry.id + " attempts=" + attempts);
        finish(false);
        return;
      }

      const delay = Math.max(0, Number(delays[attempts - 1]) || 0);
      setTimeout(attempt, delay);
    }

    attempt();
    return {
      cancel: function () { completed = true; },
      get attempts() { return attempts; }
    };
  }

  function getHostEntry(hostId) {
    const key = hostViewKey(hostId);
    const entry = key ? newtWebViews.get(key) : null;
    return entry && entry.isHost ? entry : null;
  }

  function getWebViewForElement(hostId, elementId) {
    const key = webViewElementKey(hostId, elementId);
    const entryKey = webViewElementMap.get(key);
    return entryKey === undefined ? null : (newtWebViews.get(entryKey) || null);
  }

  function getPrimaryWebView() {
    let hostFallback = null;
    for (const entry of newtWebViews.values()) {
      if (!entry.isHost) return entry;
      if (!hostFallback) hostFallback = entry;
    }
    return hostFallback;
  }

  function syncWebViewLayerBounds(hostBrowser) {
    const layer = document.getElementById("newt-webview-layer");
    if (!layer || !hostBrowser || !hostBrowser.getBoundingClientRect) return;
    try {
      const hostRect = hostBrowser.getBoundingClientRect();
      const parent = layer.offsetParent || layer.parentElement || document.documentElement;
      const parentRect = parent && parent.getBoundingClientRect
        ? parent.getBoundingClientRect()
        : { left: 0, top: 0 };
      const parentBorderLeft = parent ? (parent.clientLeft || 0) : 0;
      const parentBorderTop = parent ? (parent.clientTop || 0) : 0;

      layer.style.position = "absolute";
      layer.style.left = Math.round(hostRect.left - parentRect.left - parentBorderLeft) + "px";
      layer.style.top = Math.round(hostRect.top - parentRect.top - parentBorderTop) + "px";
      layer.style.width = Math.max(0, Math.round(hostRect.width)) + "px";
      layer.style.height = Math.max(0, Math.round(hostRect.height)) + "px";
      layer.style.margin = "0";
      layer.style.padding = "0";
      layer.style.overflow = "hidden";
      // The transparent layer must not eat toolbar clicks. Its browser children
      // explicitly opt back into pointer events.
      layer.style.pointerEvents = "none";
      layer.style.zIndex = "20";
    } catch (e) {
      log("syncWebViewLayerBounds failed: " + e);
    }
  }

  function observeWebViewLayer(hostBrowser) {
    if (!hostBrowser || overlaySync.has(hostBrowser)) return;
    const refresh = function () {
      syncWebViewLayerBounds(hostBrowser);
    };
    overlaySync.set(hostBrowser, refresh);
    window.addEventListener("resize", refresh, true);
    window.addEventListener("scroll", refresh, true);
    try {
      if (typeof ResizeObserver === "function") {
        const observer = new ResizeObserver(refresh);
        observer.observe(hostBrowser);
        // Keep a strong reference for the life of the host browser.
        const hostEntry = hostBridges.get(hostBrowser);
        if (hostEntry) hostEntry.layerResizeObserver = observer;
      }
    } catch (e) {
      log("webview layer ResizeObserver unavailable: " + e);
    }
    refresh();
  }

  function applyWebViewBounds(browser, bounds) {
    if (!browser || !bounds) return;
    browser.style.position = "absolute";
    browser.style.left = Math.round(finiteNumber(bounds.x, 0)) + "px";
    browser.style.top = Math.round(finiteNumber(bounds.y, 0)) + "px";
    browser.style.width = Math.max(0, Math.round(finiteNumber(bounds.width, 0))) + "px";
    browser.style.height = Math.max(0, Math.round(finiteNumber(bounds.height, 0))) + "px";
    browser.style.margin = "0";
    browser.style.padding = "0";
    browser.style.border = "0";
    browser.style.pointerEvents = "auto";
    // DOM <newt-webview> content is the active app surface. Keep it above
    // Node-created WebContentsView overlays (node:* use z-index 10).
    browser.style.zIndex = "30";
  }

  function applyWebViewVisible(entry, visible) {
    const bounds = entry.bounds || {};
    const width = finiteNumber(bounds.width, 0);
    const height = finiteNumber(bounds.height, 0);
    const show = !!visible && width >= 1 && height >= 1;
    entry.visible = show;
    entry.browser.style.display = show ? "block" : "none";
    entry.browser.hidden = !show;
  }

  // Legacy/local-browser path. The normal Newt.js path uses a remote host and
  // the IPC protocol below, but keeping this registration path makes the
  // non-remote fallback work without exporting XUL nodes across compartments.
  function registerWebView(element) {
    try {
      const layer = document.getElementById("newt-webview-layer");
      if (!layer) throw new Error("Could not find #newt-webview-layer");

      const browser = document.createXULElement("browser");
      browser.setAttribute("type", "content");
      browser.setAttribute("remote", "true");
      browser.setAttribute("maychangeremoteness", "true");
      browser.setAttribute("src", "about:blank");
      browser.style.position = "absolute";
      browser.style.display = "none";
      browser.style.zIndex = "30";
      browser.style.border = "0";
      browser.style.pointerEvents = "auto";
      layer.appendChild(browser);

      const id = ++domWebViewSeq;
      const entry = {
        id: id,
        key: domViewKey(id),
        kind: "dom",
        isHost: false,
        el: element,
        browser: browser,
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        visible: false
      };
      newtWebViews.set(entry.key, entry);
      wireWebViewBrowser(entry);
      updateWebViewState(entry);
      return entry.id;
    } catch (e) {
      dump("[NewtJS-ERR] registerWebView: " + e + "\n" + (e.stack || "") + "\n");
      return -1;
    }
  }

  function updateWebViewGeometry(id, left, top, width, height, visible) {
    const key = domViewKey(id);
    const entry = key ? newtWebViews.get(key) : null;
    if (!entry || entry.isHost) return;
    entry.bounds = {
      x: finiteNumber(left, 0),
      y: finiteNumber(top, 0),
      width: Math.max(0, finiteNumber(width, 0)),
      height: Math.max(0, finiteNumber(height, 0))
    };
    applyWebViewBounds(entry.browser, entry.bounds);
    applyWebViewVisible(entry, visible);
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

    let triggeringPrincipal = null;
    try {
      triggeringPrincipal = Services.scriptSecurityManager.createContentPrincipal(uri, {});
    } catch (principalError) {
      // Never fall back to the system principal for page-controlled navigation.
      // A null principal preserves isolation for unusual/custom URI schemes.
      try {
        triggeringPrincipal = Services.scriptSecurityManager.createNullPrincipal({});
      } catch (nullPrincipalError) {
        log("could not create a safe triggering principal: " + principalError + "; " + nullPrincipalError);
        return false;
      }
    }

    try {
      entry.browser.loadURI(uri, { triggeringPrincipal: triggeringPrincipal });
    } catch (e) {
      try {
        const navigation = webViewNavigation(entry);
        if (!navigation) throw e;
        navigation.loadURI(uri, Ci.nsIWebNavigation.LOAD_FLAGS_NONE, null, null, null);
      } catch (error) {
        log("webview loadURL failed: " + error);
        return false;
      }
    }
    fireWebViewEvent(entry, "did-start-loading");
    return true;
  }

  function publishWebViewState(entry, eventName) {
    const state = updateWebViewState(entry);
    if (entry.isHost) return state;
    log("Publishing WebView state key=" + (entry.key || domViewKey(entry.id)) +
        " event=" + String(eventName || "state-changed") +
        " url=" + state.url + " canGoBack=" + state.canGoBack +
        " canGoForward=" + state.canGoForward);
    const payload = Object.assign({
      elementId: entry.elementId,
      viewId: entry.key || domViewKey(entry.id),
      event: eventName || "state-changed"
    }, state);
    sendFrameMessage(getHostEntry(entry.hostId), "newt:state", payload);
    fireWebViewEvent(entry, eventName || "state-changed", state);
    return state;
  }

  function wireWebViewBrowser(entry) {
    const browser = entry.browser;
    const progressListener = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onLocationChange(aProgress, aRequest, aLocation) {
        try { if (aProgress && aProgress.isTopLevel === false) return; } catch (e) {}
        const url = (function () {
          try { return aLocation ? String(aLocation.spec) : webViewURL(entry); } catch (e) { return ""; }
        })();
        if (!url || url === "about:blank") return;
        publishWebViewState(entry, "did-navigate");
      },
      onStateChange(aProgress, aRequest, aFlags, aStatus) {
        try { if (aProgress && aProgress.isTopLevel === false) return; } catch (e) {}
        if (aFlags & Ci.nsIWebProgressListener.STATE_START) {
          publishWebViewState(entry, "did-start-loading");
        }
        if (aFlags & Ci.nsIWebProgressListener.STATE_STOP) {
          publishWebViewState(entry, "did-finish-load");
        }
      },
      onProgressChange() {},
      onStatusChange() {},
      onSecurityChange() {},
      onLinkIconChange() {},
      onContentBlockingEvent() {}
    };
    entry.progressListener = progressListener;
    try {
      browser.addProgressListener(progressListener,
        Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT | Ci.nsIWebProgress.NOTIFY_LOCATION);
    } catch (e) {
      log("webview addProgressListener failed: " + e);
    }

    entry.titleListener = function () {
      publishWebViewState(entry, "page-title-updated");
    };
    try { browser.addEventListener("DOMTitleChanged", entry.titleListener); } catch (e) {}
  }

  function createWebViewForHost(hostEntry, data) {
    const elementId = String(data.elementId || "");
    if (!elementId || elementId.length > 160) throw new Error("Invalid webview elementId");

    const key = webViewElementKey(hostEntry.id, elementId);
    const existingId = webViewElementMap.get(key);
    if (existingId !== undefined) {
      const existing = newtWebViews.get(existingId);
      if (existing) {
        sendFrameMessage(hostEntry, "newt:created", Object.assign({
          elementId: elementId,
          viewId: existing.key || domViewKey(existing.id)
        }, getWebViewState(existing)));
        return existing;
      }
      webViewElementMap.delete(key);
    }

    const layer = document.getElementById("newt-webview-layer");
    if (!layer) throw new Error("Could not find #newt-webview-layer");

    const browser = document.createXULElement("browser");
    browser.setAttribute("type", "content");
    browser.setAttribute("remote", "true");
    browser.setAttribute("maychangeremoteness", "true");
    browser.setAttribute("src", "about:blank");
    browser.style.position = "absolute";
    browser.style.display = "none";
    browser.style.zIndex = "30";
    browser.style.border = "0";
    browser.style.margin = "0";
    browser.style.padding = "0";
    browser.style.backgroundColor = "transparent";
    browser.style.pointerEvents = "auto";

    const hostManager = hostEntry.manager;
    const childId = ++domWebViewSeq;
    const entry = {
      id: childId,
      key: domViewKey(childId),
      kind: "dom",
      hostId: hostEntry.id,
      elementId: elementId,
      isHost: false,
      el: null,
      browser: browser,
      manager: hostManager,
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      visible: false
    };

    layer.appendChild(browser);
    newtWebViews.set(entry.key, entry);
    webViewElementMap.set(key, entry.key);
    wireWebViewBrowser(entry);

    const rect = data.rect || {};
    updateWebViewGeometry(entry.id, rect.left, rect.top, rect.width, rect.height,
      data.visible !== false);

    if (typeof data.userAgent === "string" && data.userAgent) {
      try { browser.customUserAgent = data.userAgent; } catch (e) {}
    }

    const initialURL = String(data.src || "").trim();
    if (initialURL) loadWebViewURL(entry, initialURL);

    sendFrameMessage(hostEntry, "newt:created", Object.assign({
      elementId: elementId,
      viewId: entry.key
    }, getWebViewState(entry)));
    log("Created child webview key=" + entry.key +
        " numericId=" + entry.id + " elementId=" + elementId);
    return entry;
  }

  function unregisterWebView(id) {
    const key = domViewKey(id);
    const entry = key ? newtWebViews.get(key) : null;
    if (!entry || entry.isHost) return;
    newtWebViews.delete(entry.key || key);
    webViewElementMap.delete(webViewElementKey(entry.hostId, entry.elementId));
    try {
      if (entry.progressListener) entry.browser.removeProgressListener(entry.progressListener);
    } catch (e) {}
    try {
      if (entry.titleListener) entry.browser.removeEventListener("DOMTitleChanged", entry.titleListener);
    } catch (e) {}
    try { entry.browser.remove(); } catch (e) { /* already detached */ }
  }

  function destroyWebViewsForHost(hostId) {
    const ids = [];
    for (const entry of newtWebViews.values()) {
      if (!entry.isHost && entry.hostId === Number(hostId)) ids.push(entry.key);
    }
    ids.forEach(unregisterWebView);
  }

  function invokeWebView(id, method, value) {
    const key = domViewKey(id);
    const entry = key ? newtWebViews.get(key) : null;
    if (!entry) throw new Error("WebView not found: " + id);
    log("Routing WebView command method=" + String(method) +
        " key=" + entry.key + " elementId=" + String(entry.elementId || "legacy") +
        " url=" + webViewURL(entry));
    const navigation = webViewNavigation(entry);

    switch (String(method)) {
      case "loadURL":
        return loadWebViewURL(entry, value);
      case "goBack":
        if (!navigation || !navigation.canGoBack) return false;
        navigation.goBack();
        return true;
      case "goForward":
        if (!navigation || !navigation.canGoForward) return false;
        navigation.goForward();
        return true;
      case "reload":
        if (!navigation) return false;
        navigation.reload(Ci.nsIWebNavigation.LOAD_FLAGS_NONE);
        return true;
      case "stop":
        if (!navigation) return false;
        navigation.stop(Ci.nsIWebNavigation.STOP_ALL);
        return true;
      case "canGoBack":
        return webViewCanGoBack(entry);
      case "canGoForward":
        return webViewCanGoForward(entry);
      case "url":
        return webViewURL(entry);
      case "title":
        return webViewTitle(entry);
      default:
        throw new Error("Unknown webview method: " + method);
    }
  }

  function setupRemoteBrowserListeners(manager, hostId) {
    const hostEntry = getHostEntry(hostId);
    if (!hostEntry) throw new Error("Host browser entry missing: " + hostId);
    hostEntry.messageListeners = hostEntry.messageListeners || [];
    if (hostEntry.listenersBoundManager === manager) return;

    // Remove listeners from the previous browser message manager before
    // binding this host to a replacement manager after a remoteness switch.
    hostEntry.messageListeners.forEach(function (item) {
      try { item.manager.removeMessageListener(item.name, item.listener); } catch (e) {}
    });
    hostEntry.messageListeners = [];
    hostEntry.listenersBoundManager = manager;
    hostEntry.manager = manager;

    function addListener(name, callback) {
      const listener = function (message) {
        const data = message && message.data ? message.data : {};
        if (Number(data.hostId) !== Number(hostId)) return;
        callback(data, message);
      };
      manager.addMessageListener(name, listener);
      hostEntry.messageListeners.push({ manager: manager, name: name, listener: listener });
    }

    function addUnscopedListener(name, callback) {
      const listener = function (message) {
        callback(message && message.data ? message.data : {}, message);
      };
      manager.addMessageListener(name, listener);
      hostEntry.messageListeners.push({ manager: manager, name: name, listener: listener });
    }

    // Each top-level frame-script instance requests its host identity. This
    // matters when Fission changes the content process: delayed frame scripts
    // can be created again in the replacement process after the original init
    // message was already sent. frame.js filters requests to top-level frames.
    addUnscopedListener("newt:requestInit", function (requestData) {
      log("Received newt:requestInit hostId=" + hostId +
          " protocol=" + String(requestData.protocol || "unknown"));
      sendFrameMessageWithRetry(hostEntry, "newt:init", {
        preloadState: preloadState || "",
        reason: "requestInit"
      }, {
        label: "requestInit response",
        delays: [50, 100, 200, 350, 500, 750, 1000],
        onComplete: function (sent, detail) {
          if (sent) {
            log("Answered newt:requestInit for hostId=" + hostId +
                " attempts=" + detail.attempts);
          } else {
            log("Could not answer newt:requestInit for hostId=" + hostId +
                " attempts=" + detail.attempts);
          }
        }
      });
    });

    addListener("newt:ready", function (data) {
      hostEntry.ready = true;
      log("Frame bridge ready for hostId=" + hostId + " url=" + String(data.url || ""));
    });

    // A new top-level app document invalidates its old <newt-webview> nodes.
    // This arrives before the new document's custom elements emit create.
    addListener("newt:document", function () {
      destroyWebViewsForHost(hostId);
    });

    addListener("newt:create", function (data) {
      try {
        createWebViewForHost(hostEntry, data);
      } catch (e) {
        sendFrameMessage(hostEntry, "newt:created", {
          elementId: String(data.elementId || ""),
          ok: false,
          error: String(e && e.message ? e.message : e)
        });
        log("newt:create failed: " + e);
      }
    });

    addListener("newt:geometry", function (data) {
      const entry = getWebViewForElement(hostId, data.elementId);
      if (!entry) return;
      const rect = data.rect || data;
      updateWebViewGeometry(entry.key, rect.left, rect.top, rect.width, rect.height,
        data.visible !== false);
    });

    addListener("newt:destroy", function (data) {
      const entry = getWebViewForElement(hostId, data.elementId);
      if (entry) unregisterWebView(entry.key);
    });

    ["loadURL", "goBack", "goForward", "reload", "stop"].forEach(function (method) {
      addListener("newt:" + method, function (data) {
        const entry = getWebViewForElement(hostId, data.elementId);
        const commandId = String(data.commandId || "");
        let response;
        try {
          if (!entry) throw new Error("WebView is not created: " + data.elementId);
          const value = method === "loadURL" ? data.url : "";
          log("IPC newt:" + method + " hostId=" + hostId +
              " elementId=" + String(data.elementId || "") +
              " target=" + entry.key);
          response = { ok: true, result: invokeWebView(entry.key, method, value) };
        } catch (e) {
          response = { ok: false, error: String(e && e.message ? e.message : e) };
        }
        sendFrameMessage(hostEntry, "newt:commandResult", Object.assign({
          elementId: String(data.elementId || ""),
          commandId: commandId
        }, response));
      });
    });

    addUnscopedListener("__log__", function (data) {
      if (data.msg) dump("[FrameJS] " + String(data.msg) + "\n");
    });
  }

  function installRemoteWebViewHost(webview) {
    if (hostBridges.has(webview)) return hostBridges.get(webview);

    const manager = webview.messageManager;
    if (!manager) {
      log("No messageManager for remote host browser");
      return null;
    }

    const hostId = ++hostBridgeSeq;
    const hostEntry = {
      id: hostId,
      key: hostViewKey(hostId),
      kind: "host",
      isHost: true,
      el: null,
      browser: webview,
      manager: manager,
      visible: true,
      ready: false,
      frameScriptLoaded: false,
      listenersBoundManager: null,
      messageListeners: []
    };
    newtWebViews.set(hostEntry.key, hostEntry);
    hostBridges.set(webview, hostEntry);

    try {
      setupRemoteBrowserListeners(manager, hostEntry.id);
      observeWebViewLayer(webview);
      logProcessSnapshot(webview, "INITIAL");
      manager.loadFrameScript("resource://newt-frame/frame.js", true);
      hostEntry.frameScriptLoaded = true;
      // frame.js requests newt:init after registering its listeners. Unlike a
      // one-shot init here, the request/response handshake also covers a later
      // process switch under Fission. Only the top-level frame sends requests.
      log("Remote host frame script loaded; awaiting requestInit, hostId=" + hostEntry.id);
      return hostEntry;
    } catch (e) {
      log("Remote host bridge installation failed: " + e);
      for (const item of hostEntry.messageListeners) {
        try { item.manager.removeMessageListener(item.name, item.listener); } catch (e2) {}
      }
      newtWebViews.delete(hostEntry.key);
      hostBridges.delete(webview);
      return null;
    }
  }

  function installWebViewComponent(webview) {
    log(">>> installWebViewComponent CALLED, isRemote=" + webview.isRemoteBrowser);
    try {
      let contentWindow;
      let scope;
      
      // Remote host: all <newt-webview> operations are relayed through the
      // frame-script protocol. Never pass DOM/XUL objects across this boundary.
      if (webview.isRemoteBrowser) {
        installRemoteWebViewHost(webview);
        return;
      }
      
      // Non-remote browser (legacy path)
      try {
        contentWindow = webview.contentWindow;
        if (!contentWindow || !contentWindow.document) return;
        scope = contentWindow.wrappedJSObject || contentWindow;
      } catch (e) {
        return;
      }
      if (!scope) return;

      // Export bridge API for <newt-webview> elements in the app page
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
          newtWebViews.forEach(function (entry) {
            if (entry.isHost) return;
            let connected = false;
            try { connected = !!entry.el.isConnected; } catch (e) { }
            if (!connected) unregisterWebView(entry.key);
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
    } catch (err) {
      dump("[NewtJS-ERR] " + err + "\n" + (err.stack || "") + "\n");
    }
  }

  // ============================================================
  // Startup
  // ============================================================

  try {
    applyWindowConfig();
    initIpc();
  } catch (e) {
    dump("[NewtJS FATAL ERROR] " + e + "\n");
  }

  window.addEventListener("load", function () {
    try {
      applyWindowConfig();
      if (getEnv("NEWT_NODE_MODE", "")) startActionPolling();
      attachBridge();
      loadContent();
    } catch (e) {
      dump("[NewtJS FATAL ERROR] " + e + "\n");
    }
  });

  function attachBridge() {
    log("attachBridge called");
    const webview = document.getElementById("webview");
    log("attachBridge webview=" + !!webview);
    if (!webview || webview.__newtBridgeAttached) return;
    webview.__newtBridgeAttached = true;
    log("attachBridge proceeding");
    installWebViewComponent(webview);
  }

dump("[NewtJS-PARSE] IIFE completed, script fully parsed\n");

})();