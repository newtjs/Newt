const NEWT_DEBUG_EARLY = (function () {
  try {
    const env = Components.classes["@mozilla.org/process/environment;1"]
                  .getService(Components.interfaces.nsIEnvironment);
    const value = env.get("NEWT_DEBUG");
    return !!(value && value !== "0");
  } catch (e) { return false; }
})();

if (NEWT_DEBUG_EARLY) dump("[NewtJS-PARSE] window.js parsing started\n");

if (NEWT_DEBUG_EARLY) dump("[NewtJS-PARSE] About to start IIFE\n");

(function () {
  "use strict";

  if (NEWT_DEBUG_EARLY) dump("[NewtJS-IIFE] IIFE started\n");

  const Cc = Components.classes;
  const Ci = Components.interfaces;
  const Cu = Components.utils;

  if (NEWT_DEBUG_EARLY) dump("[NewtJS-IIFE] Components loaded\n");



  function log(message) {
    if (NEWT_DEBUG_EARLY) dump("[NewtJS] " + message + "\n");
  }
  function logError(message) {
    dump("[NewtJS] " + message + "\n");
  }

  if (NEWT_DEBUG_EARLY) dump("[NewtJS-IIFE] log function defined\n");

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






    try {
      Services.prefs.setIntPref("permissions.default.camera", 2);
      Services.prefs.setIntPref("permissions.default.microphone", 2);
    } catch (e) {}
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
        logError("Cannot initialize app document: host bridge entry missing url=" + currentURL);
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
            logError("App document init message still unavailable; hostId=" + hostEntry.id +
                " url=" + currentURL + " attempts=" + detail.attempts +
                " retryRound=" + retryRound);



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
        } catch (e) { logError("currentURI error: " + e); }
        log("installWebViewComponentOnReady STATE_STOP uri=" + uri);
        logProcessSnapshot(webview, "STATE_STOP");
        if (!uri || uri === "about:blank") return;

        if (uri.indexOf("resource://newt-app/") === 0) {
          sendInitForCurrentDocument("parent-state-stop", uri);
          return;
        }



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
      logError("Could not add progress listener: " + e);
    }

    readyEvents.forEach(function (name) {
      try { webview.addEventListener(name, onHostReady, true); }
      catch (e) { logError("Could not listen for " + name + ": " + e); }
    });



    setTimeout(function () {
      if (done) return;
      log("installWebViewComponentOnReady timeout fallback");
      logProcessSnapshot(webview, "TIMEOUT FALLBACK");
      sendInitForCurrentDocument("timeout-fallback");
      installWebViewComponent(webview);
    }, 3000);
  }





  let ipcOutput = null;
  const ipcEncoder = new TextEncoder();

  let ipcBytes = new Uint8Array(0);
  let ipcDecoder = new TextDecoder("utf-8", { stream: true });
  let nextRequestId = 1;
  const pendingRequests = new Map();

  function handleIpcResponse(line) {
    let response;
    try {
      response = JSON.parse(line);
    } catch (e) {
      logError("Invalid IPC response: " + line);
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

      const rawOutput = transport.openOutputStream(0, -1, 0);
      ipcOutput = Cc["@mozilla.org/binaryoutputstream;1"]
                     .createInstance(Ci.nsIBinaryOutputStream);
      ipcOutput.setOutputStream(rawOutput);
      const auth = JSON.stringify({ auth: token }) + "\n";
      ipcOutput.writeByteArray(ipcEncoder.encode(auth));
      ipcOutput.flush();

      const input = transport.openInputStream(0, -1, 0);

      const pump = Cc["@mozilla.org/network/input-stream-pump;1"]
                       .createInstance(Ci.nsIInputStreamPump);
      pump.init(input, 0, 0, true);

      const listener = {
        onStartRequest: function () {},
        onStopRequest: function () {


          try { ipcDecoder.decode(); } catch (e) {}
          ipcBytes = new Uint8Array(0);
          ipcDecoder = new TextDecoder("utf-8", { stream: true });
          ipcOutput = null;
          const error = new Error("IPC disconnected");
          for (const pending of pendingRequests.values()) pending.reject(error);
          pendingRequests.clear();
        },
        onDataAvailable: function (request, stream, offset, count) {
          const binary = Cc["@mozilla.org/binaryinputstream;1"]
                           .createInstance(Ci.nsIBinaryInputStream);
          binary.setInputStream(stream);
          const chunk = binary.readByteArray(count);

          const merged = new Uint8Array(ipcBytes.length + chunk.length);
          merged.set(ipcBytes, 0);
          merged.set(chunk, ipcBytes.length);
          ipcBytes = merged;

          let newline;
          while ((newline = ipcBytes.indexOf(0x0A)) >= 0) {
            const lineBytes = ipcBytes.slice(0, newline);
            ipcBytes = ipcBytes.slice(newline + 1);

            const line = ipcDecoder.decode(lineBytes);
            if (line.trim()) handleIpcResponse(line);
          }
        },
        QueryInterface: ChromeUtils.generateQI([
          "nsIRequestObserver", "nsIStreamListener"
        ])
      };

      pump.asyncRead(listener, null);
      log("IPC connected: " + socketPath);



      sendIpcRequest("newt:preloadState", "").then(function (state) {
        preloadState = typeof state === "string" ? state : "";
        log("preload state received (" + preloadState.length + " bytes)");
        for (const entry of newtWebViews.values()) {
          if (!entry || !entry.isHost) continue;
          sendFrameMessage(entry, "newt:preloadState", {
            preloadState: preloadState || ""
          });
        }
      }, function (error) {
        logError("preload state unavailable: " + error);
      });
    } catch (e) {
      ipcOutput = null;
      logError("IPC init error: " + e);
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
        ipcOutput.writeByteArray(ipcEncoder.encode(payload));
        ipcOutput.flush();
      } catch (e) {
        pendingRequests.delete(id);
        reject(e);
      }
    });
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

  let rendererReadySent = false;
  function notifyRendererReady() {
    if (rendererReadySent) return;
    rendererReadySent = true;
    sendIpcRequest("newt:rendererReady", "").catch(function () {});
  }





  const nativeViews = new Map();

  function emitViewEvent(id, event, extra) {
    try {
      sendIpcRequest("newt:viewEvent", JSON.stringify(Object.assign({ id: id, event: event }, extra || {}))).catch(function () {});
    } catch (e) {}
  }





  const CONTEXT_FRAME_SCRIPT = "resource://newt-frame/context.js";
  const MAX_CONTEXT_STRING = 4096;
  const MAX_SELECTION = 64 * 1024;
  const MENU_MAX_ITEMS = 100;
  const MENU_MAX_DEPTH = 4;
  const MENU_TYPES = ["normal", "separator", "checkbox", "radio", "submenu"];
  const MEDIA_TYPES = ["none", "image", "audio", "video", "canvas"];
  const MENU_SOURCE_TYPES = ["none", "mouse", "keyboard", "touch", "pen"];
  const EDIT_FLAG_NAMES = ["canUndo", "canRedo", "canCut", "canCopy",
                           "canPaste", "canDelete", "canSelectAll"];
  const MEDIA_FLAG_NAMES = ["inError", "isPaused", "isMuted", "isLooping"];
  const STRING_PARAM_NAMES = ["linkURL", "linkText", "linkProtocol", "pageURL",
                              "frameURL", "srcURL", "titleText", "altText",
                              "suggestedFilename", "referrerPolicy", "frameCharset"];

  const openMenus = new Map();
  let lastContextPoint = null;


  const contextManagerIds = new WeakMap();
  let contextManagerSeq = 0;
  function contextManagerLabel(manager) {
    if (!manager) return "none";
    if (!contextManagerIds.has(manager)) {
      contextManagerIds.set(manager, ++contextManagerSeq);
    }
    return "mm" + contextManagerIds.get(manager);
  }
  function browserLabel(entry) {
    let uri = "";
    try { uri = String(entry.browser.currentURI && entry.browser.currentURI.spec || ""); } catch (e) {}
    return "kind=" + entry.kind + " id=" + entry.id + " uri=" + uri;
  }

  function ipcFinite(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function ipcString(value, max) {
    if (value === null || value === undefined) return "";
    let text = String(value);
    const limit = Number(max) > 0 ? Number(max) : MAX_CONTEXT_STRING;
    if (text.length > limit) text = text.slice(0, limit);
    return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  }

  function ipcChoice(choices, value, fallback) {
    const text = typeof value === "string" ? value : "";
    return choices.indexOf(text) >= 0 ? text : fallback;
  }

  function ipcFlags(names, raw) {
    const flags = {};
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    names.forEach(function (name) { flags[name] = !!source[name]; });
    return flags;
  }



  function sanitizeContextParams(raw) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const params = {
      x: ipcFinite(source.x, 0),
      y: ipcFinite(source.y, 0),
      screenX: ipcFinite(source.screenX, 0),
      screenY: ipcFinite(source.screenY, 0),
      menuSourceType: ipcChoice(MENU_SOURCE_TYPES, source.menuSourceType, "none"),
      linkURL: "",
      linkText: "",
      linkProtocol: "",
      pageURL: "",
      frameURL: "",
      srcURL: "",
      mediaType: ipcChoice(MEDIA_TYPES, source.mediaType, "none"),
      hasImageContents: !!source.hasImageContents,
      titleText: "",
      altText: "",
      suggestedFilename: "",
      referrerPolicy: "",
      selectionText: ipcString(source.selectionText, MAX_SELECTION),
      isEditable: !!source.isEditable,
      spellcheckEnabled: !!source.spellcheckEnabled,
      formControlType: ipcString(source.formControlType, 64) || "none",
      editFlags: ipcFlags(EDIT_FLAG_NAMES, source.editFlags),
      mediaFlags: ipcFlags(MEDIA_FLAG_NAMES, source.mediaFlags),
      frameCharset: "",
      frameId: ipcFinite(source.frameId, 0),
      isTopLevelFrame: !!source.isTopLevelFrame,
      target: null
    };
    STRING_PARAM_NAMES.forEach(function (name) {
      params[name] = ipcString(source[name], MAX_CONTEXT_STRING);
    });
    params.selectionText = ipcString(source.selectionText, MAX_SELECTION);
    params.frameCharset = ipcString(source.frameCharset, 64);
    return params;
  }

  function handleContextMenu(entry, data) {
    if (!entry || !entry.browser || !data || typeof data !== "object") return;
    log("contextmenu received " + browserLabel(entry) +
        " manager=" + contextManagerLabel(entry.contextManager) +
        " x=" + (data.params && data.params.x) + " y=" + (data.params && data.params.y) +
        " screenX=" + (data.params && data.params.screenX) +
        " screenY=" + (data.params && data.params.screenY));
    const params = sanitizeContextParams(data.params);
    try {
      params.pageURL = ipcString(
        entry.browser.currentURI && entry.browser.currentURI.spec || "",
        MAX_CONTEXT_STRING
      );
    } catch (e) {
      params.pageURL = "";
    }
    lastContextPoint = {
      screenX: params.screenX,
      screenY: params.screenY,
      x: params.x,
      y: params.y
    };

    if (entry.kind === "node") {
      params.target = { kind: "view", viewId: Number(entry.id) || 0 };
      emitViewEvent(entry.id, "context-menu", { params: params });
    }
  }

  function attachContextMenu(entry) {
    if (!entry || !entry.browser) return;
    attachPageControl(entry);
    let manager = null;
    try { manager = entry.browser.messageManager; } catch (e) {}
    if (!manager) {
      logError("attachContextMenu no manager " + browserLabel(entry));
      return;
    }
    if (entry.contextManager === manager && entry.contextListener) return;

    const previousManager = entry.contextManager || null;
    detachContextMenu(entry);
    try {
      let scriptLoaded = false;
      if (entry.contextLoadedManager !== manager) {
        manager.loadFrameScript(CONTEXT_FRAME_SCRIPT, true);
        entry.contextLoadedManager = manager;
        scriptLoaded = true;
      }
      const listener = function (message) {
        const data = message && message.data ? message.data : {};
        handleContextMenu(entry, data);
      };
      manager.addMessageListener("newt:contextmenu", listener);
      entry.contextManager = manager;
      entry.contextListener = listener;
      log("attachContextMenu attached " + browserLabel(entry) +
          " prev=" + contextManagerLabel(previousManager) +
          " manager=" + contextManagerLabel(manager) +
          " scriptLoaded=" + scriptLoaded + " listener=true");
    } catch (e) {
      logError("attachContextMenu failed: " + e);
    }
  }

  function detachContextMenu(entry) {
    if (!entry) return;
    try {
      if (entry.contextManager && entry.contextListener) {
        log("detachContextMenu " + browserLabel(entry) +
            " manager=" + contextManagerLabel(entry.contextManager));
        entry.contextManager.removeMessageListener("newt:contextmenu", entry.contextListener);
      }
    } catch (e) {}
    entry.contextManager = null;
    entry.contextListener = null;
  }








  const PAGE_CONTROL_FRAME_SCRIPT = "resource://newt-frame/page-control.js";
  const MEDIA_DENY_FRAME_SCRIPT = "resource://newt-frame/media-deny.js";
  const pendingPageCommands = new Map();
  let pageCommandSeq = 0;

  function attachPageControl(entry) {
    if (!entry || !entry.browser) return false;
    let manager = null;
    try { manager = entry.browser.messageManager; } catch (e) {}
    if (!manager) return false;
    if (entry.pageControlManager === manager && entry.pageControlListener) return false;
    let justLoaded = false;
    try {
      if (entry.pageControlLoadedManager !== manager) {
        manager.loadFrameScript(PAGE_CONTROL_FRAME_SCRIPT, true);

        try { manager.loadFrameScript(MEDIA_DENY_FRAME_SCRIPT, true); } catch (e) {}
        entry.pageControlLoadedManager = manager;
        justLoaded = true;
      }
      const listener = function (message) {
        const data = message && message.data ? message.data : {};
        const commandId = String(data.commandId || "");
        log("pageCommandResult view=" + entry.id + " commandId=" + commandId + " ok=" + data.ok);
        const pending = pendingPageCommands.get(commandId);
        if (!pending) return;
        pendingPageCommands.delete(commandId);
        clearTimeout(pending.timer);
        if (data.ok) pending.resolve(data.result === undefined ? null : data.result);
        else pending.reject(new Error(String(data.error || "Page command failed")));
      };
      manager.addMessageListener("newt:pageCommandResult", listener);
      entry.pageControlManager = manager;
      entry.pageControlListener = listener;
    } catch (e) {
      logError("attachPageControl failed: " + e);
    }
    return justLoaded;
  }

  function detachPageControl(entry) {
    if (!entry) return;
    try {
      if (entry.pageControlManager && entry.pageControlListener) {
        entry.pageControlManager.removeMessageListener("newt:pageCommandResult", entry.pageControlListener);
      }
    } catch (e) {}
    entry.pageControlManager = null;
    entry.pageControlListener = null;
  }

  function rejectPendingPageCommands(entryId, reason) {
    for (const [commandId, pending] of Array.from(pendingPageCommands.entries())) {
      if (pending.entryId !== entryId) continue;
      pendingPageCommands.delete(commandId);
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
  }

  function sendPageCommand(entry, payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!entry || !entry.browser) {
        reject(new Error("Native WebContentsView not found"));
        return;
      }
      const totalTimeout = timeoutMs || 4000;
      const commandId = "pc" + (++pageCommandSeq) + "-" + entry.id;
      const timer = setTimeout(function () {
        if (pendingPageCommands.delete(commandId)) {
          reject(new Error("Page command " + payload.kind + " timed out (navigation or page did not respond)"));
        }
      }, totalTimeout);
      pendingPageCommands.set(commandId, {
        resolve: resolve, reject: reject, timer: timer, entryId: entry.id
      });
      (async function () {



        const deadline = Date.now() + totalTimeout;
        let manager = null;
        let scriptJustLoaded = false;
        while (Date.now() < deadline) {
          if (!pendingPageCommands.has(commandId)) return;
          if (attachPageControl(entry)) scriptJustLoaded = true;
          try { manager = entry.browser.messageManager; } catch (e) {}
          if (manager && entry.pageControlManager === manager && entry.pageControlListener) break;
          await new Promise(function (r) { setTimeout(r, 50); });
        }
        if (!pendingPageCommands.has(commandId)) return;
        if (!manager || entry.pageControlManager !== manager || !entry.pageControlListener) {
          pendingPageCommands.delete(commandId);
          clearTimeout(timer);
          reject(new Error("No messageManager for page command"));
          return;
        }
        if (scriptJustLoaded) {
          await new Promise(function (r) { setTimeout(r, 150); });
          if (!pendingPageCommands.has(commandId)) return;
        }
        log("sendPageCommand kind=" + payload.kind + " view=" + entry.id +
            " commandId=" + commandId + " manager=" + contextManagerLabel(manager) +
            " justLoaded=" + scriptJustLoaded);
        try {
          manager.sendAsyncMessage("newt:pageCommand",
            Object.assign({}, payload, { commandId: commandId }));
        } catch (e) {
          clearTimeout(timer);
          pendingPageCommands.delete(commandId);
          reject(e);
        }
      })().catch(function (e) {
        if (pendingPageCommands.delete(commandId)) {
          clearTimeout(timer);
          reject(e);
        }
      });
    });
  }







  function executeCookiesAction(action) {
    const userContextId = Number(action.userContextId) || 0;
    const oa = { userContextId: userContextId };
    const svc = Services.cookies;
    const cleanDomain = (d) => String(d || "").replace(/^\./, "").toLowerCase();
    const sameSiteName = (v) => {
      switch (v) {
        case Ci.nsICookie.SAMESITE_NONE: return "no_restriction";
        case Ci.nsICookie.SAMESITE_LAX: return "lax";
        case Ci.nsICookie.SAMESITE_STRICT: return "strict";
        default: return "unspecified";
      }
    };
    const serialize = (c) => {
      const out = {
        name: c.name,
        value: c.value,
        domain: c.host,
        hostOnly: !c.isDomain,
        path: c.path,
        secure: !!c.isSecure,
        httpOnly: !!c.httpOnly,
        session: !!c.isSession,
        sameSite: sameSiteName(c.sameSite)
      };
      if (!c.isSession) out.expirationDate = Math.round(c.expiry / 1000);
      return out;
    };
    function listFor(details) {
      let host = null;
      if (details.url) host = new URL(details.url).hostname;
      else if (details.domain) host = cleanDomain(details.domain);
      if (host) {
        return Array.from(svc.getCookiesFromHost(host, oa, true));
      }
      return Array.from(svc.getCookiesWithOriginAttributes(JSON.stringify(oa), null, true));
    }
    function matches(details, c) {
      if (details.name && c.name !== details.name) return false;
      if (details.path && c.path !== details.path) return false;
      if (details.domain) {
        const domain = cleanDomain(details.domain);
        const chost = String(c.rawHost || c.host || "").replace(/^\./, "").toLowerCase();
        if (!(chost === domain || domain.endsWith(chost))) return false;
      }
      if (typeof details.session === "boolean" && !!c.isSession !== details.session) return false;
      if (typeof details.secure === "boolean" && !!c.isSecure !== details.secure) return false;
      return true;
    }

    if (action.action === "cookies:get") {
      return listFor(action).filter((c) => matches(action, c)).map(serialize);
    }
    if (action.action === "cookies:set") {
      const uri = Services.io.newURI(String(action.url || ""));
      const host = action.domain ? cleanDomain(action.domain) : uri.host;
      const path = action.path || "/";
      const isSession = typeof action.expirationDate !== "number";
      const expiry = isSession
        ? Number.MAX_SAFE_INTEGER
        : svc.maybeCapExpiry(Math.round(Number(action.expirationDate) * 1000));
      let sameSite = Ci.nsICookie.SAMESITE_UNSET;
      if (action.sameSite === "no_restriction") sameSite = Ci.nsICookie.SAMESITE_NONE;
      else if (action.sameSite === "lax") sameSite = Ci.nsICookie.SAMESITE_LAX;
      else if (action.sameSite === "strict") sameSite = Ci.nsICookie.SAMESITE_STRICT;
      let schemeType = Ci.nsICookie.SCHEME_UNSET;
      if (uri.scheme === "https") schemeType = Ci.nsICookie.SCHEME_HTTPS;
      else if (uri.scheme === "http") schemeType = Ci.nsICookie.SCHEME_HTTP;
      else if (uri.scheme === "file") schemeType = Ci.nsICookie.SCHEME_FILE;
      const cv = svc.add(
        host,
        path,
        String(action.name || ""),
        String(action.value || ""),
        !!action.secure,
        !!action.httpOnly,
        isSession,
        expiry,
        oa,
        sameSite,
        schemeType,
        false
      );
      if (cv && cv.result !== Ci.nsICookieValidation.eOK) {
        throw new Error(String(cv.errorString || "Cookie rejected by Gecko"));
      }
      return true;
    }
    if (action.action === "cookies:remove") {
      const found = listFor(action).filter((c) => matches(action, c));
      let removed = false;
      for (const c of found) {
        svc.remove(c.host, c.name, c.path, oa);
        removed = true;
      }
      return removed;
    }
    throw new Error("Unknown cookie action: " + action.action);
  }



















  const PERMISSION_KEY_BY_TYPE = {
    "geolocation": "geo",
    "desktop-notification": "desktop-notification"
  };
  const permissionHandlers = new Map();
  const pendingPermissionRequests = new Map();
  let permissionsInitialized = false;
  let nextPermissionRequestSeq = 0;

  function permissionPrincipalFor(origin) {
    const uri = Services.io.newURI(String(origin || ""));
    return Services.scriptSecurityManager.createContentPrincipal(uri, {});
  }

  function effectivePermissionKey(baseKey, userContextId) {
    const uci = Number(userContextId) || 0;
    return uci ? String(baseKey) + "^userContextId=" + uci : String(baseKey);
  }

  function permissionStateName(value) {
    const perms = Ci.nsIPermissionManager;
    if (value === perms.ALLOW_ACTION) return "granted";
    if (value === perms.DENY_ACTION) return "denied";
    return "prompt";
  }

  function executePermissionsAction(action) {
    const perms = Ci.nsIPermissionManager;
    const principal = permissionPrincipalFor(action.origin);
    const type = effectivePermissionKey(action.permission, action.userContextId);
    if (action.action === "permissions:get") {
      return permissionStateName(Services.perms.testExactPermissionFromPrincipal(principal, type));
    }
    if (action.action === "permissions:set") {
      if (action.decision === "granted") {
        Services.perms.addFromPrincipal(principal, type, perms.ALLOW_ACTION);
        return true;
      }
      if (action.decision === "denied") {
        Services.perms.addFromPrincipal(principal, type, perms.DENY_ACTION);
        return true;
      }
      if (action.decision === "prompt") {
        Services.perms.removeFromPrincipal(principal, type);
        return true;
      }
      throw new Error("Unknown permission decision: " + action.decision);
    }
    if (action.action === "permissions:remove") {
      const existed = Services.perms.testExactPermissionFromPrincipal(principal, type) !== perms.UNKNOWN_ACTION;
      Services.perms.removeFromPrincipal(principal, type);
      return existed;
    }
    throw new Error("Unknown permission action: " + action.action);
  }

  function finishPermissionRequest(requestId, allowed) {
    const pending = pendingPermissionRequests.get(requestId);
    if (!pending || pending.settled) return;
    pending.settled = true;
    clearTimeout(pending.timer);
    pendingPermissionRequests.delete(requestId);
    try {
      if (allowed) pending.request.allow();
      else pending.request.cancel();
    } catch (e) {


      log("permission request finish failed id=" + requestId + ": " + e);
    }
  }

  function createNewtPermissionPrompt(type, request) {
    const permissionKey = PERMISSION_KEY_BY_TYPE[type];
    return {
      prompt: async function () {
        try {
          let principal = null;
          try { principal = request.getDelegatePrincipal(permissionKey); } catch (e) {}
          if (!principal) principal = request.principal;
          const perms = Ci.nsIPermissionManager;
          const userContextId = Number(principal.originAttributes.userContextId) || 0;
          const effectiveKey = effectivePermissionKey(permissionKey, userContextId);
          const exact = Services.perms.testExactPermissionFromPrincipal(principal, effectiveKey);
          if (exact === perms.ALLOW_ACTION) { request.allow(); return; }
          if (exact === perms.DENY_ACTION) { request.cancel(); return; }
          const handler = permissionHandlers.get(userContextId);
          if (!handler) { request.cancel(); return; }
          const origin = String(principal.originNoSuffix || principal.origin || principal.URI.spec || "").split("^")[0];
          const requestId = "pr" + (++nextPermissionRequestSeq) + "-" + userContextId + "-" + Date.now();
          const timer = setTimeout(function () {
            log("permission request timeout id=" + requestId + " type=" + type);
            finishPermissionRequest(requestId, false);
          }, handler.timeoutMs + 2000);
          pendingPermissionRequests.set(requestId, { request: request, settled: false, timer: timer });
          log("permissionRequest id=" + requestId + " type=" + type + " origin=" + origin + " uci=" + userContextId);
          sendIpcRequest("newt:permissionRequest", JSON.stringify({
            requestId: requestId, userContextId: userContextId,
            origin: origin, type: type, permission: permissionKey
          })).catch(function () { finishPermissionRequest(requestId, false); });
        } catch (e) {
          logError("permission prompt failed type=" + type + ": " + e);
          try { request.cancel(); } catch (_) {}
        }
      }
    };
  }

  async function initPermissions() {
    if (permissionsInitialized) return;
    permissionsInitialized = true;
    const importESModule = ChromeUtils.importESModule || Cu.importESModule;
    const mod = await importESModule.call(ChromeUtils, "resource://gre/modules/Integration.sys.mjs");
    mod.Integration.contentPermission.register(function (base) {
      return {
        createPermissionPrompt: function (type, request) {
          if (!PERMISSION_KEY_BY_TYPE[type]) {
            return base.createPermissionPrompt(type, request);
          }
          return createNewtPermissionPrompt(type, request);
        }
      };
    });
    log("permissions integration registered");
  }









  let downloadsInitialized = false;
  const downloadIds = new WeakMap();
  const downloadsById = new Map();
  const downloadLastSent = new Map();
  const pendingTerminalDownloads = new Map();


  const downloadIdByPartPath = new Map();
  const downloadStartedSent = new Set();
  let nextDownloadSeq = 0;

  function assignDownloadId(dl) {
    if (!downloadIds.has(dl)) {
      const id = "dl" + (++nextDownloadSeq);
      downloadIds.set(dl, id);
      downloadsById.set(id, dl);
    }
    return downloadIds.get(dl);
  }

  function downloadSnapshot(dl) {
    let url = "";
    let targetPath = "";
    let partPath = "";
    let error = null;
    try { url = String(dl.source && dl.source.url || ""); } catch (e) {}
    try { targetPath = String(dl.target && dl.target.path || ""); } catch (e) {}
    try { partPath = String(dl.target && dl.target.partFilePath || ""); } catch (e) {}
    try {
      if (dl.error) error = String(dl.error.message || dl.error);
    } catch (e) {}


    let state = "in_progress";
    try {
      if (dl.succeeded) state = "completed";
      else if (dl.canceled) state = "cancelled";
      else if (dl.error || (dl.stopped && dl.startTime)) state = "failed";
    } catch (e) {}
    return {
      url: url,
      path: targetPath,
      partPath: partPath,
      filename: targetPath ? targetPath.split("/").pop() : "",
      receivedBytes: Number(dl.currentBytes) || 0,
      totalBytes: Number(dl.totalBytes) || 0,
      state: state,
      error: error
    };
  }

  function sendDownloadEvent(kind, dl) {
    const id = assignDownloadId(dl);
    const snapshot = downloadSnapshot(dl);
    log("downloadEvent kind=" + kind + " id=" + id + " state=" + snapshot.state +
        " recv=" + snapshot.receivedBytes + " total=" + snapshot.totalBytes +
        " err=" + snapshot.error + " url=" + snapshot.url +
        " part=" + snapshot.partPath);
    if (snapshot.partPath) downloadIdByPartPath.set(snapshot.partPath, id);
    if (kind === "started") downloadStartedSent.add(id);
    const payload = JSON.stringify({ kind: kind, id: id, snapshot: snapshot });





    const terminal = snapshot.state === "completed" ||
      snapshot.state === "failed" || snapshot.state === "cancelled";
    if (terminal) {
      pendingTerminalDownloads.set(id, { payload: payload, snapshot: snapshot });
    }
    let attemptsLeft = terminal ? 30 : 2;
    const attempt = function () {
      let settled = false;
      const timer = setTimeout(function () {
        if (!settled && attemptsLeft > 0) { attemptsLeft--; attempt(); }
      }, terminal ? 1000 : 1200);
      sendIpcRequest("newt:downloadEvent", payload).then(function () {
        settled = true;
        clearTimeout(timer);
        log("downloadEvent acked id=" + id + " kind=" + kind + " state=" + snapshot.state);
        downloadLastSent.set(id, JSON.stringify(snapshot));
        pendingTerminalDownloads.delete(id);
      }).catch(function (e) {
        settled = true;
        clearTimeout(timer);
        logError("downloadEvent send failed kind=" + kind + " id=" + id + ": " + e);
        if (attemptsLeft > 0) { attemptsLeft--; attempt(); }
      });
    };
    try {
      attempt();
    } catch (e) {}
  }

  async function initDownloads() {
    if (downloadsInitialized) return;
    downloadsInitialized = true;
    const importESModule = ChromeUtils.importESModule || Cu.importESModule;
    const mod = await importESModule.call(ChromeUtils, "resource://gre/modules/Downloads.sys.mjs");
    const Downloads = mod.Downloads;
    const list = await Downloads.getList(Downloads.PUBLIC);
    list.addView({
      onDownloadAdded: function (dl) { sendDownloadEvent("started", dl); },
      onDownloadChanged: function (dl) { sendDownloadEvent("changed", dl); },
      onDownloadRemoved: function (dl) {
        const id = downloadIds.get(dl);
        if (!id) return;
        downloadsById.delete(id);
        downloadLastSent.delete(id);
        downloadStartedSent.delete(id);
        for (const [partPath, partId] of downloadIdByPartPath.entries()) {
          if (partId === id) downloadIdByPartPath.delete(partPath);
        }
        try {
          sendIpcRequest("newt:downloadEvent", JSON.stringify({
            kind: "removed", id: id, snapshot: downloadSnapshot(dl)
          })).catch(function () {});
        } catch (e) {}
      }
    });
    log("downloads observer attached");










    try {
      Services.ww.registerNotification({
        observe: function (subject, topic) {
          if (topic !== "domwindowopened" || !subject || subject === window) return;
          const win = subject;
          const openedAt = Date.now();


          const poll = function () {
            let closed = false;
            try { closed = !!win.closed; } catch (e) { closed = true; }
            if (closed || Date.now() - openedAt > 120000) return;
            let title = "";
            try { title = (win.document && win.document.title) || ""; } catch (e) {}
            if (title.indexOf("Downloading ") === 0) {
              const alertPath = title.slice("Downloading ".length).trim();
              const downloadId = downloadIdByPartPath.get(alertPath);
              if (downloadId && downloadStartedSent.has(downloadId)) {
                try {
                  log("suppressing download error alert for " + downloadId + ": " + title);
                  win.close();
                } catch (e) {}
                return;
              }
            }
            try { win.setTimeout(poll, 200); } catch (e) {}
          };
          try { win.setTimeout(poll, 200); } catch (e) {}
        }
      });
    } catch (e) {
      logError("downloads alert watcher failed: " + e);
    }




    setInterval(function () {
      for (const [id, pending] of pendingTerminalDownloads.entries()) {
        if (downloadLastSent.get(id) === JSON.stringify(pending.snapshot)) {
          pendingTerminalDownloads.delete(id);
          continue;
        }
        log("downloadEvent resend terminal id=" + id + " state=" + pending.snapshot.state);
        sendIpcRequest("newt:downloadEvent", pending.payload).then(function () {
          downloadLastSent.set(id, JSON.stringify(pending.snapshot));
          pendingTerminalDownloads.delete(id);
        }).catch(function () {});
      }
    }, 500);
  }

  function getViewSessionHistory(entry) {
    if (!entry || !entry.browser || entry._state === "destroying") return null;
    try {
      const bc = entry.browser.browsingContext;
      return bc ? (bc.sessionHistory || null) : null;
    } catch (e) {
      return null;
    }
  }

  function sendMenuEvent(payload) {
    try {
      sendIpcRequest("newt:menuEvent", JSON.stringify(payload)).catch(function () {});
    } catch (e) {}
  }

  function finalizeMenu(state, selected) {
    if (!state || state.finished) return;
    state.finished = true;
    try { clearTimeout(state.timer); } catch (e) {}
    openMenus.delete(state.menuId);
    try {
      if (state.popup && state.popup.parentNode) {
        state.popup.parentNode.removeChild(state.popup);
      }
    } catch (e) {}


    sendMenuEvent({
      type: "closed",
      menuId: state.menuId,
      selected: selected || null
    });
  }

  function hideAllMenus() {
    Array.from(openMenus.values()).forEach(function (state) {
      try { if (state.popup) state.popup.hidePopup(); } catch (e) {}
      finalizeMenu(state, state.selected);
    });
  }

  function hideNativeMenu(menuId) {
    const state = openMenus.get(String(menuId || ""));
    if (!state) return;
    try { state.popup.hidePopup(); } catch (e) {}
    finalizeMenu(state, state.selected);
  }

  function sanitizeMenuItem(raw, depth) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (depth > MENU_MAX_DEPTH) return null;
    const item = {
      type: ipcChoice(MENU_TYPES, raw.type, "normal"),
      label: ipcString(raw.label, 1024),
      enabled: raw.enabled !== false,
      visible: raw.visible !== false,
      checked: !!raw.checked,
      id: null,
      routingId: null,
      submenu: null
    };
    if (typeof raw.id === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(raw.id)) {
      item.id = raw.id;
    }
    if (typeof raw.routingId === "string" && /^[A-Za-z0-9_.:-]{1,96}$/.test(raw.routingId)) {
      item.routingId = raw.routingId;
    }
    if (item.type === "submenu" && Array.isArray(raw.submenu) &&
        depth < MENU_MAX_DEPTH) {
      item.submenu = sanitizeMenuItems(raw.submenu, depth + 1);
    }
    return item;
  }

  function sanitizeMenuItems(rawItems, depth) {
    if (!Array.isArray(rawItems) || rawItems.length > MENU_MAX_ITEMS) return null;
    const items = [];
    for (let i = 0; i < rawItems.length; i++) {
      const item = sanitizeMenuItem(rawItems[i], depth || 0);
      if (item) items.push(item);
    }
    return items;
  }

  function buildXULMenu(items, depth) {
    const popup = document.createXULElement("menupopup");
    items.forEach(function (item) {
      if (item.type === "separator") {
        popup.appendChild(document.createXULElement("menuseparator"));
        return;
      }
      if (item.type === "submenu") {
        const menu = document.createXULElement("menu");
        menu.setAttribute("label", item.label);
        if (!item.enabled) menu.setAttribute("disabled", "true");
        if (!item.visible) menu.setAttribute("hidden", "true");
        menu.appendChild(buildXULMenu(item.submenu || [], depth + 1));
        popup.appendChild(menu);
        return;
      }
      const menuitem = document.createXULElement("menuitem");
      menuitem.setAttribute("label", item.label);
      if (!item.enabled) menuitem.setAttribute("disabled", "true");
      if (!item.visible) menuitem.setAttribute("hidden", "true");
      if (item.type === "checkbox" || item.type === "radio") {
        menuitem.setAttribute("type", item.type);
        if (item.checked) menuitem.setAttribute("checked", "true");
      }
      if (item.routingId) menuitem.setAttribute("data-routing-id", item.routingId);
      popup.appendChild(menuitem);
    });
    return popup;
  }

  function menuAnchor(action) {
    const target = action && action.target && typeof action.target === "object"
      ? action.target : null;
    if (target && target.kind === "view") {
      const entry = nativeViews.get(nodeViewKey(ipcFinite(target.viewId, 0)));
      if (entry) return entry.browser;
    }
    return document.getElementById("webview");
  }

  function showNativeMenu(action) {
    const menuId = typeof action.menuId === "string" ? action.menuId : "";
    if (!menuId || !/^[A-Za-z0-9_.:-]{1,96}$/.test(menuId)) {
      logError("menu:popup rejected: invalid menuId");
      return;
    }
    const items = sanitizeMenuItems(action.items, 0);
    if (!items) {
      logError("menu:popup rejected: invalid menu items");
      return;
    }

    hideAllMenus();
    const popup = buildXULMenu(items, 0);
    document.documentElement.appendChild(popup);
    const state = { menuId: menuId, popup: popup, selected: null, finished: false, timer: null };
    openMenus.set(menuId, state);

    popup.addEventListener("command", function (event) {
      if (state.finished) return;
      const routingId = event && event.target &&
        typeof event.target.getAttribute === "function"
          ? String(event.target.getAttribute("data-routing-id") || "") : "";
      if (!routingId) return;
      let itemId = null;
      let foundItem = null;
      function find(list) {
        for (let i = 0; i < list.length; i++) {
          if (list[i].routingId === routingId) { itemId = list[i].id; foundItem = list[i]; return true; }
          if (list[i].submenu && find(list[i].submenu)) return true;
        }
        return false;
      }
      find(items);
      let checkedNow;
      let propChecked;
      try { propChecked = event.target.checked; } catch (e) { propChecked = undefined; }
      if (typeof propChecked === "boolean") {
        checkedNow = propChecked;
      } else {



        let attrChecked = false;
        try { attrChecked = event.target.getAttribute("checked") !== null; } catch (e) {}
        checkedNow = attrChecked;
      }


      if (foundItem && foundItem.type === "radio") checkedNow = true;
      log("menu command routing=" + routingId + " type=" + (foundItem && foundItem.type) +
          " checkedProp=" + (function () { try { return String(event.target.checked); } catch (e) { return "?"; } })() +
          " checkedAttr=" + (function () { try { return String(event.target.getAttribute("checked")); } catch (e) { return "?"; } })() +
          " checkedNow=" + checkedNow);
      state.selected = { routingId: routingId, itemId: itemId, checked: checkedNow };
    }, false);

    popup.addEventListener("popuphidden", function () {
      finalizeMenu(state, state.selected);
    }, false);

    state.timer = setTimeout(function () {
      finalizeMenu(state, state.selected);
    }, 10 * 60 * 1000);

    log("menu:popup request menuId=" + menuId +
        " screenX=" + action.screenX + " screenY=" + action.screenY +
        " x=" + action.x + " y=" + action.y +
        " lastContext=" + JSON.stringify(lastContextPoint));
    const screenX = ipcFinite(action.screenX, null);
    const screenY = ipcFinite(action.screenY, null);
    const relativeX = ipcFinite(action.x, null);
    const relativeY = ipcFinite(action.y, null);
    const innerX = ipcFinite(window.mozInnerScreenX, ipcFinite(window.screenX, 0));
    const innerY = ipcFinite(window.mozInnerScreenY, ipcFinite(window.screenY, 0));

    try {
      if (screenX !== null && screenY !== null) {


        popup.openPopupAtScreen(screenX, screenY, true);
      } else if (relativeX !== null && relativeY !== null) {

        popup.openPopupAtScreen(innerX + relativeX, innerY + relativeY, true);
      } else if (lastContextPoint && (lastContextPoint.x || lastContextPoint.y)) {
        popup.openPopup(menuAnchor(action), "after_start",
                        lastContextPoint.x, lastContextPoint.y, true);
      } else if (lastContextPoint) {
        popup.openPopupAtScreen(lastContextPoint.screenX, lastContextPoint.screenY, true);
      } else {
        popup.openPopupAtScreen(
          innerX + (window.innerWidth || 0) / 2,
          innerY + (window.innerHeight || 0) / 2,
          true
        );
      }
    } catch (e) {
      logError("menu:popup failed: " + e);
      finalizeMenu(state, null);
    }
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

    const layer = document.getElementById("newt-view-layer") || document.documentElement;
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
      titleListener: null,
      contextDebugListeners: [],
      zoomFactor: 1,
      cssSeq: 0,
      _faviconUrl: ""
    };

    try {
      browser.setAttribute("type", "content");
      browser.setAttribute("remote", "true");
      browser.setAttribute("maychangeremoteness", "true");
      browser.setAttribute("src", "about:blank");
      browser.setAttribute("usercontextid", String(Number(action.userContextId) || 0));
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
      attachContextMenu(entry);





      const frameLoaderListener = function () {
        let manager = null;
        try { manager = browser.messageManager; } catch (e) {}
        log("native browser event=XULFrameLoaderCreated " + browserLabel(entry) +
            " manager=" + contextManagerLabel(manager) +
            " contextManager=" + contextManagerLabel(entry.contextManager) +
            " loadedManager=" + contextManagerLabel(entry.contextLoadedManager));
        attachContextMenu(entry);
      };
      try {
        browser.addEventListener("XULFrameLoaderCreated", frameLoaderListener, true);
        entry.contextDebugListeners.push({ name: "XULFrameLoaderCreated", listener: frameLoaderListener });
      } catch (e) {
        logError("native browser frame-loader listener failed: " + e);
      }

      const P = Ci.nsIWebProgressListener;





      let navPhase = "idle";
      let navCycleFailed = false;
      let navJustFailed = false;
      let navCycleUrl = "";
      let navDestUrl = "";














      let lastInPageLocation = null;
      let lastInPageAt = 0;

      function navIsTop(progress) {
        try { return progress.isTopLevel === true; } catch (e) { return false; }
      }
      function navRequestUrl(request) {
        try {
          const ch = request.QueryInterface(Ci.nsIChannel);
          if (ch.originalURI && ch.originalURI.spec) return String(ch.originalURI.spec);
        } catch (e) {}
        try {
          if (request.URI && request.URI.spec) return String(request.URI.spec);
        } catch (e) {}
        return "";
      }
      function navCurrentUrl() {
        try { return String(browser.currentURI && browser.currentURI.spec || ""); } catch (e) { return ""; }
      }
      function navState(extra) {
        let title = "";
        try { title = browser.contentTitle || ""; } catch (e) {}
        return Object.assign({
          url: navCurrentUrl(),
          title: title,
          canGoBack: !!browser.canGoBack,
          canGoForward: !!browser.canGoForward
        }, extra || {});
      }
      function emitFavicon(entry, url) {
        if (!url || url === entry._faviconUrl) return;
        entry._faviconUrl = url;
        emitViewEvent(entry.id, "page-favicon-updated", { favicons: [url], url: url });
      }





      function fetchFaviconForEntry(entry) {


        let attempts = 0;
        const attempt = function () {
          attempts++;
          sendPageCommand(entry, { kind: "getFaviconLinks" }, 3000).then(function (urls) {
            const list = Array.isArray(urls) ? urls.filter(function (u) { return typeof u === "string" && u; }) : [];
            if (list.length) emitFavicon(entry, list[0]);
            else if (attempts < 3) setTimeout(attempt, 500);
          }).catch(function () {
            if (attempts < 3) setTimeout(attempt, 500);
          });
        };
        attempt();
      }
      function navErrorName(status) {
        try {
          const name = ChromeUtils.getXPCOMErrorName(status);
          return name ? String(name) : null;
        } catch (e) { return null; }
      }

      const listener = {
        QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsIWebProgressListener2", "nsISupportsWeakReference"]),
        onStateChange(aProgress, aRequest, aFlags, aStatus) {
          if (!navIsTop(aProgress)) return;
          if ((aFlags & P.STATE_START) && (aFlags & P.STATE_IS_DOCUMENT)) {

            attachContextMenu(entry);
            const orig = navRequestUrl(aRequest);
            if (!orig || orig === "about:blank") return;
            if (navPhase === "idle" || navPhase === "docDone") {
              navPhase = "loading";
              navCycleFailed = false;
              navJustFailed = false;
              navCycleUrl = orig;
              navDestUrl = "";
              entry._faviconUrl = "";
              emitViewEvent(id, "did-start-loading", navState({ url: orig }));
              if (entry.zoomFactor && entry.zoomFactor !== 1) {
                sendPageCommand(entry, { kind: "setZoom", factor: entry.zoomFactor }, 3000)
                  .catch(function () {});
              }
            }
            return;
          }
          if ((aFlags & P.STATE_STOP) && (aFlags & P.STATE_IS_DOCUMENT)) {
            if (navPhase !== "loading") return;
            const orig = navRequestUrl(aRequest);
            const validatedURL = navDestUrl || orig || navCurrentUrl();
            if (aStatus === 0) {
              emitViewEvent(id, "did-finish-load", navState({ url: validatedURL }));
              fetchFaviconForEntry(entry);
              if (entry.zoomFactor && entry.zoomFactor !== 1) {
                sendPageCommand(entry, { kind: "setZoom", factor: entry.zoomFactor }, 3000)
                  .catch(function () {});
              }
            } else {
              navCycleFailed = true;
              emitViewEvent(id, "did-fail-load", navState({
                url: validatedURL,
                errorCode: aStatus,
                errorDescription: navErrorName(aStatus),
                validatedURL: validatedURL || null,
                isMainFrame: true
              }));
            }
            navPhase = "docDone";
            return;
          }
          if ((aFlags & P.STATE_STOP) && (aFlags & P.STATE_IS_WINDOW)) {
            if (navPhase === "idle") {
              fetchFaviconForEntry(entry);
              return;
            }
            fetchFaviconForEntry(entry);
            navJustFailed = navCycleFailed;
            navPhase = "idle";
            navCycleFailed = false;
            navCycleUrl = "";
            navDestUrl = "";
            emitViewEvent(id, "did-stop-loading", navState());
            if (entry.zoomFactor && entry.zoomFactor !== 1) {
              sendPageCommand(entry, { kind: "setZoom", factor: entry.zoomFactor }, 3000)
                .catch(function () {});
            }
          }
        },
        onLocationChange(aProgress, aRequest, aLocation, aFlags) {
          if (!navIsTop(aProgress)) return;
          let url = "";
          try {
            url = aLocation ? String(aLocation.spec) :
              (browser.currentURI ? String(browser.currentURI.spec) : "");
          } catch (e) {}
          if (!url || url === "about:blank") return;
          const sameDocument = !!(aFlags & P.LOCATION_CHANGE_SAME_DOCUMENT);
          const errorPage = !!(P.LOCATION_CHANGE_ERROR_PAGE &&
            (aFlags & P.LOCATION_CHANGE_ERROR_PAGE));
          if (sameDocument) {
            const now = Date.now();



            if (aLocation && aLocation === lastInPageLocation &&
                now - lastInPageAt < 100) {
              return;
            }
            lastInPageLocation = aLocation || null;
            lastInPageAt = now;
            emitViewEvent(id, "did-navigate-in-page", navState({ url: url }));
            return;
          }
          lastInPageLocation = null;
          if (errorPage) {
            if (navPhase === "loading") {
              navCycleFailed = true;
              navDestUrl = url;
              navPhase = "docDone";
              emitViewEvent(id, "did-fail-load", navState({
                url: url,
                errorCode: null,
                errorDescription: null,
                validatedURL: url,
                isMainFrame: true
              }));
            } else if (navPhase === "idle" && !navJustFailed) {


              emitViewEvent(id, "did-fail-load", navState({
                url: url,
                errorCode: null,
                errorDescription: null,
                validatedURL: url,
                isMainFrame: true
              }));
            } else if (navPhase === "idle") {
              navJustFailed = false;
            }

            return;
          }
          if (navPhase === "loading") navDestUrl = url;
          emitViewEvent(id, "did-navigate", navState({ url: url }));
          if (entry.zoomFactor && entry.zoomFactor !== 1) {
            sendPageCommand(entry, { kind: "setZoom", factor: entry.zoomFactor }, 3000)
              .catch(function () {});
          }
        },
        onProgressChange() {},
        onStatusChange() {},
        onSecurityChange() {},
        onLinkIconChange(aProgress, aRequest, aIconURL, aIsPreload) {
          if (!navIsTop(aProgress)) return;
          let url = "";
          try { url = String(aIconURL && aIconURL.spec || ""); } catch (e) {}
          log("linkIconChange view=" + id + " url=" + url + " preload=" + aIsPreload);
          emitFavicon(entry, url);
        },
        onContentBlockingEvent() {}
      };
      entry.progressListener = listener;
      try {
        browser.addProgressListener(listener,
          Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT |
          Ci.nsIWebProgress.NOTIFY_STATE_WINDOW |
          Ci.nsIWebProgress.NOTIFY_LOCATION);
      } catch (error) {

        logError("nativeView addProgressListener failed: " + error);
      }

      entry.titleListener = function () {
        let title = "";
        try { title = browser.contentTitle || ""; } catch (e) {}
        emitViewEvent(id, "page-title-updated", { title: title });
      };
      try {
        browser.addEventListener("DOMTitleChanged", entry.titleListener);
      } catch (error) {
        logError("nativeView DOMTitleChanged listener failed: " + error);
      }

      log("Created native view key=" + key + " id=" + id);
      return entry;
    } catch (error) {
      nativeViews.delete(key);
      try {
        if (browser.parentNode) browser.parentNode.removeChild(browser);
      } catch (removeError) {
        logError("nativeView rollback failed id=" + id + ": " + removeError);
      }
      throw new Error("view:create failed for id " + id + ": " +
        String(error && error.message ? error.message : error));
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

      case "view:reloadIgnoringCache": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        const nav = webViewNavigation(entry);
        if (!nav || typeof nav.reload !== "function") {
          throw new Error("Native browser does not support reload()");
        }
        nav.reload(Ci.nsIWebNavigation.LOAD_FLAGS_BYPASS_CACHE);
        return true;
      }

      case "view:loadFile": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        const filePath = String(action.path || "").trim();
        if (!filePath) throw new Error("view:loadFile requires a non-empty path");
        const appDir = getEnv("NEWT_APP_DIR", "");
        const ioService = Cc["@mozilla.org/network/io-service;1"]
                            .getService(Ci.nsIIOService);
        const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
        const resolved = appDir && !filePath.includes("/") && !filePath.includes("\\")
          ? (appDir + "/" + filePath) : filePath;
        file.initWithPath(resolved);
        const uri = ioService.newFileURI(file);
        const nav = webViewNavigation(entry);
        if (!nav || typeof nav.loadURI !== "function") {
          throw new Error("Native browser does not support loadURI()");
        }

        nav.loadURI(uri, {
          triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
        });
        return true;
      }

      case "view:goToIndex": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        const index = Number(action.index);
        if (!Number.isInteger(index) || index < 0) {
          throw new Error("view:goToIndex requires a non-negative integer index");
        }
        const sh = getViewSessionHistory(entry);
        if (sh && index >= sh.count) {
          throw new Error("History index out of range: " + index);
        }



        const browser = entry.browser;
        if (typeof browser.gotoIndex !== "function") {
          const nav = webViewNavigation(entry);
          if (!nav || typeof nav.gotoIndex !== "function") {
            throw new Error("Native browser does not support gotoIndex()");
          }
          nav.gotoIndex(index, false);
          return true;
        }
        browser.gotoIndex(index);
        return true;
      }

      case "view:historyInfo": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        const sh = getViewSessionHistory(entry);
        if (!sh) return { count: 0, index: -1, entries: [] };
        let count = 0;
        let index = -1;
        try { count = sh.count; index = sh.index; } catch (e) {
          return { count: 0, index: -1, entries: [] };
        }
        const entries = [];
        for (let i = 0; i < count; i++) {
          let url = "";
          let title = "";
          try {
            const shEntry = sh.getEntryAtIndex(i);
            if (shEntry) {
              try { if (shEntry.URI) url = String(shEntry.URI.spec || ""); } catch (e) {}
              try { if (!url && shEntry.originalURI) url = String(shEntry.originalURI.spec || ""); } catch (e) {}
              try { if (shEntry.title) title = String(shEntry.title || ""); } catch (e) {}
            }
          } catch (e) {}
          entries.push({ url: url, title: title });
        }
        return { count: count, index: index, entries: entries };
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

      case "view:focus": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);



        try {
          const owner = entry.browser.ownerDocument &&
                        entry.browser.ownerDocument.defaultView;
          if (owner && typeof owner.focus === "function") owner.focus();
        } catch (e) {}
        try { entry.browser.focus(); } catch (e) {}
        return sendPageCommand(entry, { kind: "focus" }, 3000)
          .then(function () { return true; })
          .catch(function () { return true; });
      }

      case "view:executeJavaScript": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        return sendPageCommand(entry, {
          kind: "executeJS",
          code: String(action.code || "")
        });
      }

      case "view:insertCSS": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        const cssKey = "newt-css-" + (++entry.cssSeq);
        return sendPageCommand(entry, {
          kind: "insertCSS",
          css: String(action.css || ""),
          key: cssKey
        }).then(function () { return cssKey; });
      }

      case "view:removeCSS": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        return sendPageCommand(entry, {
          kind: "removeCSS",
          key: String(action.key || "")
        });
      }

      case "view:setZoom": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        entry.zoomFactor = Number(action.factor) || 1;
        return sendPageCommand(entry, {
          kind: "setZoom",
          factor: entry.zoomFactor
        }).then(function () { return true; });
      }

      case "view:findInPage": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        return sendPageCommand(entry, {
          kind: "find",
          text: String(action.text || ""),
          caseSensitive: !!action.caseSensitive,
          forward: action.forward !== false
        });
      }

      case "view:stopFindInPage": {
        const entry = key ? nativeViews.get(key) : null;
        if (!entry) throw new Error("Native WebContentsView not found: " + action.id);
        return sendPageCommand(entry, { kind: "stopFind" })
          .then(function () { return true; });
      }

      case "view:destroy": {
        const entry = key ? nativeViews.get(key) : null;

        if (!entry) return true;
        rejectPendingPageCommands(entry.id, "WebContentsView was destroyed");
        detachPageControl(entry);
        detachContextMenu(entry);
        (entry.contextDebugListeners || []).forEach(function (item) {
          try { entry.browser.removeEventListener(item.name, item.listener, true); } catch (e) {}
        });
        entry.contextDebugListeners = [];
        hideAllMenus();
        try {
          if (entry.progressListener) {
            entry.browser.removeProgressListener(entry.progressListener);
          }
        } catch (error) {
          logError("nativeView removeProgressListener failed id=" + id + ": " + error);
        }
        try {
          if (entry.titleListener) {
            entry.browser.removeEventListener("DOMTitleChanged", entry.titleListener);
          }
        } catch (error) {
          logError("nativeView remove title listener failed id=" + id + ": " + error);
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
      logError("Could not report view action result actionId=" + action.actionId +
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
        const result = await executeNativeViewAction(action);
        await reportViewActionResult(action, true, result);
      } catch (error) {
        logError("Native view action failed action=" + action.action +
            " id=" + action.id + " actionId=" + String(action.actionId || "") +
            ": " + error);
        await reportViewActionResult(action, false, null, error);
      }
      return;
    }

    if (typeof action.action === "string" && action.action.indexOf("cookies:") === 0) {
      try {
        const result = executeCookiesAction(action);
        await sendIpcRequest("newt:cookiesResult", JSON.stringify({
          cookieOpId: action.cookieOpId, ok: true, result: result
        })).catch(function () {});
      } catch (error) {
        logError("Cookies action failed action=" + action.action + ": " + error);
        await sendIpcRequest("newt:cookiesResult", JSON.stringify({
          cookieOpId: action.cookieOpId, ok: false,
          error: String(error && error.message ? error.message : error)
        })).catch(function () {});
      }
      return;
    }

    if (typeof action.action === "string" && action.action.indexOf("permissions:") === 0 &&
        (action.action === "permissions:get" || action.action === "permissions:set" ||
         action.action === "permissions:remove")) {
      try {
        const result = executePermissionsAction(action);
        await sendIpcRequest("newt:permissionsResult", JSON.stringify({
          permissionOpId: action.permissionOpId, ok: true, result: result
        })).catch(function () {});
      } catch (error) {
        logError("Permissions action failed action=" + action.action + ": " + error);
        await sendIpcRequest("newt:permissionsResult", JSON.stringify({
          permissionOpId: action.permissionOpId, ok: false,
          error: String(error && error.message ? error.message : error)
        })).catch(function () {});
      }
      return;
    }

    if (action.action === "permissions:respond") {
      finishPermissionRequest(String(action.requestId || ""), action.decision === "granted");
      return;
    }

    if (action.action === "download:cancel") {
      try {
        const dl = downloadsById.get(String(action.downloadId || ""));
        if (!dl) throw new Error("Download not found: " + action.downloadId);
        await dl.cancel();
        await sendIpcRequest("newt:downloadResult", JSON.stringify({
          downloadOpId: action.downloadOpId, ok: true, result: true
        })).catch(function () {});
      } catch (error) {
        logError("Download cancel failed: " + error);
        await sendIpcRequest("newt:downloadResult", JSON.stringify({
          downloadOpId: action.downloadOpId, ok: false,
          error: String(error && error.message ? error.message : error)
        })).catch(function () {});
      }
      return;
    }

    switch (action.action) {
      case "downloads:init":
        initDownloads().catch(function (e) { logError("downloads init failed: " + e); });
        break;
      case "permissions:init":
        initPermissions().catch(function (e) { logError("permissions init failed: " + e); });
        break;
      case "permissions:setHandler": {
        initPermissions().catch(function (e) { logError("permissions init failed: " + e); });
        const uci = Number(action.userContextId) || 0;
        if (action.hasHandler) {
          const timeoutMs = Number(action.timeoutMs);
          permissionHandlers.set(uci, {
            timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30000
          });
        } else {
          permissionHandlers.delete(uci);
        }
        break;
      }
      case "setTitle":
        document.documentElement.setAttribute("title", String(action.value));
        try { window.title = String(action.value); } catch (e) {}
        break;
      case "minimize":
        try { window.minimize(); } catch (e) { logError("minimize failed: " + e); }
        break;
      case "maximize":
        try { window.maximize(); } catch (e) { logError("maximize failed: " + e); }
        break;
      case "close":
        try { window.close(); } catch (e) { logError("close failed: " + e); }
        break;
      case "menu:popup":
        showNativeMenu(action);
        return;
      case "menu:closePopup":
        hideNativeMenu(action.menuId);
        return;
      case "app:setUserAgentFallback":
        if (typeof action.userAgent === "string" && action.userAgent) {
          try {
            Services.prefs.setStringPref("general.useragent.override", action.userAgent);
          } catch (e) {
            logError("Could not set fallback User-Agent: " + e);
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
          logError("Invalid queued window action: " + error);
          nextDelay = 30;
          return;
        }
        await handleWindowAction(action);
      }).catch(function (error) {
        logError("Window action polling failed: " + error);
        nextDelay = 250;
      }).finally(function () {
        pollInFlight = false;
        setTimeout(pollNext, nextDelay);
      });
    }

    pollNext();
  }







  const newtWebViews = new Map();
  const hostBridges = new WeakMap();
  let hostBridgeSeq = 0;

  function hostViewKey(id) {
    const numericId = Number(id);
    return Number.isSafeInteger(numericId) && numericId > 0
      ? "host:" + String(numericId)
      : null;
  }

  function nodeViewKey(id) {
    const numericId = Number(id);
    return Number.isFinite(numericId) && numericId !== 0
      ? "node:" + String(numericId)
      : null;
  }

  function logProcessSnapshot(browser, stage) {
    const info = {
      stage: String(stage || "snapshot"),
      uri: "",
      isRemoteBrowser: null
    };
    try { info.uri = String(browser.currentURI && browser.currentURI.spec || ""); } catch (e) {}
    try { info.isRemoteBrowser = !!browser.isRemoteBrowser; } catch (e) {}
    log("[PROCESS] " + JSON.stringify(info));
    return info;
  }

  function getCurrentHostManager(hostEntry) {
    if (!hostEntry || !hostEntry.browser) return null;
    let currentManager = null;
    try { currentManager = hostEntry.browser.messageManager; } catch (e) {
      logError("Could not reacquire browser.messageManager for hostId=" + hostEntry.id + ": " + e);
    }
    if (!currentManager) return hostEntry.manager || null;
    if (currentManager !== hostEntry.manager) {
      log("Browser messageManager identity changed for hostId=" + hostEntry.id +
          "; rebinding listeners and delayed frame script");
      hostEntry.manager = currentManager;
      setupRemoteBrowserListeners(currentManager, hostEntry);
      if (hostEntry.frameScriptLoaded) {
        try {
          currentManager.loadFrameScript("resource://newt-frame/frame.js", true);
          log("Delayed frame script loaded on replacement messageManager hostId=" + hostEntry.id);
        } catch (e) {
          logError("Could not load frame script on replacement messageManager: " + e);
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
      return false;
    }
    try {
      manager.sendAsyncMessage(name, Object.assign({ hostId: hostEntry.id }, data || {}));
      return true;
    } catch (e) {
      logError("sendFrameMessage " + name + " failed hostId=" + hostEntry.id + ": " + e);
      return false;
    }
  }

  function sendFrameMessageWithRetry(hostEntry, name, data, options) {
    const opts = options || {};
    const delays = Array.isArray(opts.delays) ? opts.delays.slice() : [50, 100, 200, 400, 800];
    let attempts = 0;
    let completed = false;

    function finish(sent) {
      if (completed) return;
      completed = true;
      if (typeof opts.onComplete === "function") {
        try { opts.onComplete(sent, { attempts: attempts, label: opts.label || name }); }
        catch (e) {}
      }
    }

    function attempt() {
      if (completed) return;
      attempts++;
      if (sendFrameMessage(hostEntry, name, data)) { finish(true); return; }
      if (attempts > delays.length) { finish(false); return; }
      setTimeout(attempt, Math.max(0, Number(delays[attempts - 1]) || 0));
    }

    attempt();
  }

  function setupRemoteBrowserListeners(manager, hostEntry) {
    const hostId = hostEntry.id;
    hostEntry.messageListeners = hostEntry.messageListeners || [];
    if (hostEntry.listenersBoundManager === manager) return;

    hostEntry.messageListeners.forEach(function (item) {
      try { item.manager.removeMessageListener(item.name, item.listener); } catch (e) {}
    });
    hostEntry.messageListeners = [];
    hostEntry.listenersBoundManager = manager;
    hostEntry.manager = manager;

    function addUnscopedListener(name, callback) {
      const listener = function (message) {
        callback(message && message.data ? message.data : {}, message);
      };
      manager.addMessageListener(name, listener);
      hostEntry.messageListeners.push({ manager: manager, name: name, listener: listener });
    }



    addUnscopedListener("newt:requestInit", function (requestData) {
      sendFrameMessageWithRetry(hostEntry, "newt:init", {
        preloadState: preloadState || "",
        reason: "requestInit"
      }, {
        label: "newt:init",
        delays: [50, 100, 200, 350, 500, 750, 1000]
      });
    });


    addUnscopedListener("newt:preloadCall", function (raw) {
      let data;
      if (typeof raw === "string") {
        try { data = JSON.parse(raw); }
        catch (parseError) {
          log("preloadCall invalid JSON: " + String(parseError));
          return;
        }
      } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        data = raw;
      } else {
        log("preloadCall invalid payload");
        return;
      }
      const callId = Number(data.callId) || 0;
      const fnId = Number(data.fnId);
      const args = Array.isArray(data.args) ? data.args : [];
      if (!callId || !Number.isFinite(fnId)) return;
      sendIpcRequest("newt:preloadCall", JSON.stringify([fnId, encodePayload(args)])).then(
        function (result) {
          sendFrameMessage(hostEntry, "newt:preloadCallResult", {
            callId: callId,
            ok: true,
            result: decodePayload(result)
          });
        },
        function (error) {
          sendFrameMessage(hostEntry, "newt:preloadCallResult", {
            callId: callId,
            ok: false,
            error: String(error && error.message ? error.message : error)
          });
        }
      );
    });

    addUnscopedListener("newt:ready", function (data) {
      hostEntry.ready = true;
      log("App page bridge ready hostId=" + hostId +
          " url=" + String(data && data.url || ""));


      notifyRendererReady();
    });

    addUnscopedListener("__log__", function (data) {
      if (data.msg) log("[FrameJS] " + String(data.msg));
    });
  }

  function installHostBridge(webview) {
    if (hostBridges.has(webview)) return hostBridges.get(webview);
    const manager = webview.messageManager;
    if (!manager) {
      log("No messageManager for app host browser");
      return null;
    }
    const hostEntry = {
      id: ++hostBridgeSeq,
      key: hostViewKey(hostBridgeSeq),
      kind: "host",
      isHost: true,
      browser: webview,
      manager: manager,
      ready: false,
      frameScriptLoaded: false,
      listenersBoundManager: null,
      messageListeners: []
    };
    newtWebViews.set(hostEntry.key, hostEntry);
    hostBridges.set(webview, hostEntry);
    try {
      setupRemoteBrowserListeners(manager, hostEntry);
      manager.loadFrameScript("resource://newt-frame/frame.js", true);
      hostEntry.frameScriptLoaded = true;
      log("App host frame script loaded hostId=" + hostEntry.id);
      return hostEntry;
    } catch (e) {
      logError("App host bridge installation failed: " + e);
      hostEntry.messageListeners.forEach(function (item) {
        try { item.manager.removeMessageListener(item.name, item.listener); } catch (e2) {}
      });
      newtWebViews.delete(hostEntry.key);
      hostBridges.delete(webview);
      return null;
    }
  }

  function installWebViewComponent(webview) {
    if (!webview || !webview.isRemoteBrowser) return;
    installHostBridge(webview);
  }





  try {
    applyWindowConfig();
    initIpc();
  } catch (e) {
    dump("[NewtJS FATAL ERROR] " + e + "\n");
  }




  let bwLastWidth = 0;
  let bwLastHeight = 0;
  let bwFocused = false;
  let bwClosedSent = false;
  let bwResizeFrame = 0;

  function sendBrowserWindowEvent(payload) {
    try {
      sendIpcRequest("newt:browserWindowEvent", JSON.stringify(payload)).catch(function () {});
    } catch (e) {}
  }

  function installBrowserWindowEventListeners() {
    window.addEventListener("resize", function () {
      if (bwResizeFrame) return;
      bwResizeFrame = requestAnimationFrame(function () {
        bwResizeFrame = 0;
        const w = window.outerWidth || 0;
        const h = window.outerHeight || 0;
        if (!w || !h) return;
        if (w === bwLastWidth && h === bwLastHeight) return;
        bwLastWidth = w;
        bwLastHeight = h;
        sendBrowserWindowEvent({ event: "resize", width: w, height: h });
      });
    });
    window.addEventListener("focus", function () {
      if (bwFocused) return;
      bwFocused = true;
      sendBrowserWindowEvent({ event: "focus" });
    });
    window.addEventListener("blur", function () {
      bwFocused = false;
    });
    window.addEventListener("unload", function () {
      if (bwClosedSent) return;
      bwClosedSent = true;
      sendBrowserWindowEvent({ event: "closed" });
    }, false);
  }

  window.addEventListener("load", function () {
    try {
      applyWindowConfig();
      if (getEnv("NEWT_NODE_MODE", "")) startActionPolling();
      installBrowserWindowEventListeners();
      attachBridge();
      loadContent();
    } catch (e) {
      dump("[NewtJS FATAL ERROR] " + e + "\n");
    }
  });

  window.addEventListener("unload", function () {
    hideAllMenus();
    lastContextPoint = null;
  }, false);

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