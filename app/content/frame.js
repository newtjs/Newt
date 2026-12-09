/*
 * Newt.js privileged frame-script bridge (v4).
 * Loaded with browser.messageManager.loadFrameScript(..., true).
 * The page-side Custom Element lives in page.js and is evaluated in the
 * actual app Window global via mozIJSSubScriptLoader.loadSubScript().
 */
(function NewtFrameBridge() {
  "use strict";

  if (typeof addMessageListener !== "function" ||
      typeof sendAsyncMessage !== "function" ||
      typeof content === "undefined" ||
      typeof docShell === "undefined" ||
      typeof Components === "undefined") {
    return;
  }

  const Cc = Components.classes;
  const Ci = Components.interfaces;
  const Cu = Components.utils;
  const PAGE_SCRIPT_URL = "resource://newt-frame/page.js";

  let hostId = 0;
  let preloadState = "";
  let currentPageWindow = null;
  const injectedWindows = new WeakSet();
  const injectingWindows = new WeakSet();

  function frameLog(message) {
    try {
      sendAsyncMessage("__log__", { msg: String(message) });
    } catch (e) {}
  }

  function isTopLevelFrame() {
    try {
      const bc = docShell.browsingContext;
      if (bc) return bc.parent === null;
    } catch (e) {}
    try {
      return docShell.sameTypeParent == null;
    } catch (e) {}
    try {
      return docShell.sameTypeRootTreeItem === docShell;
    } catch (e) {
      return false;
    }
  }

  function getDocumentURL(doc, pageWindow) {
    try {
      if (doc && doc.documentURI) return String(doc.documentURI);
    } catch (e) {}
    try {
      if (pageWindow && pageWindow.location) return String(pageWindow.location.href || "");
    } catch (e) {}
    return "";
  }

  function belongsToHostBrowser(pageWindow) {
    if (!pageWindow || !isTopLevelFrame()) return false;

    try {
      const pageBC = pageWindow.browsingContext;
      const hostBC = docShell.browsingContext;
      if (pageBC && hostBC) return Number(pageBC.id) === Number(hostBC.id);
    } catch (e) {}

    // Older Gecko fallback. This is intentionally only a fallback because
    // WindowProxy identity can be less reliable across process changes.
    try {
      return pageWindow === content;
    } catch (e) {}

    return false;
  }

  function relayToPage(kind, data) {
    const pageWindow = currentPageWindow;
    if (!pageWindow) return;

    try {
      const pageDocument = pageWindow.document;
      const event = pageDocument.createEvent("CustomEvent");
      event.initCustomEvent(
        "newt:parent-message",
        false,
        false,
        JSON.stringify(Object.assign({ kind: String(kind) }, data || {}))
      );
      pageWindow.dispatchEvent(event);
    } catch (e) {
      frameLog("relayToPage(" + kind + ") failed: " + e);
    }
  }

  function installIntoPage(pageWindow, sourceDocument) {
    if (!hostId || !isTopLevelFrame() || !pageWindow) return;
    if (!belongsToHostBrowser(pageWindow)) {
      frameLog("install skipped: document does not belong to host browser");
      return;
    }

    let pageDocument;
    let pageURL;
    try {
      pageDocument = sourceDocument || pageWindow.document;
      pageURL = getDocumentURL(pageDocument, pageWindow);
    } catch (e) {
      frameLog("could not inspect page window: " + e);
      return;
    }

    if (!pageDocument || !pageURL || pageURL === "about:blank") {
      frameLog("install deferred: empty/about:blank document url=" + pageURL);
      return;
    }
    if (!pageDocument.documentElement) {
      frameLog("install deferred: documentElement not ready url=" + pageURL);
      return;
    }

    // The host document is the trusted application shell, not an arbitrary
    // website. Add another explicitly trusted prefix here if Newt supports it.
    if (pageURL.indexOf("resource://newt-app/") !== 0) {
      frameLog("install skipped for non-app document: " + pageURL);
      return;
    }

    if (injectedWindows.has(pageWindow)) {
      currentPageWindow = pageWindow;
      return;
    }
    if (injectingWindows.has(pageWindow)) return;
    injectingWindows.add(pageWindow);
    currentPageWindow = pageWindow;

    frameLog("install attempt url=" + pageURL + " hostId=" + hostId);

    try {
      // IMPORTANT: Cu.exportFunction targets the unwaived Window wrapper.
      // Passing Cu.waiveXrays(pageWindow) here can fail cross-compartment
      // security checks and also bypasses the intended Xray boundary.
      Cu.exportFunction(function (messageType, payloadJSON) {
        const allowed = {
          create: "newt:create",
          geometry: "newt:geometry",
          destroy: "newt:destroy",
          loadURL: "newt:loadURL",
          goBack: "newt:goBack",
          goForward: "newt:goForward",
          reload: "newt:reload",
          stop: "newt:stop"
        };
        const channel = allowed[String(messageType || "")];
        if (!channel) return false;

        let payload;
        try {
          payload = JSON.parse(String(payloadJSON || "{}"));
        } catch (e) {
          frameLog("invalid page message JSON: " + e);
          return false;
        }
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;

        payload.hostId = hostId;
        try {
          sendAsyncMessage(channel, payload);
          return true;
        } catch (e) {
          frameLog("send " + channel + " failed: " + e);
          return false;
        }
      }, pageWindow, { defineAs: "__newtPost" });

      // Page script calls this only after customElements.define() succeeds.
      Cu.exportFunction(function () {
        if (injectedWindows.has(pageWindow)) return true;
        injectingWindows.delete(pageWindow);
        injectedWindows.add(pageWindow);
        currentPageWindow = pageWindow;
        sendAsyncMessage("newt:ready", { hostId: hostId, url: pageURL });
        frameLog("page bridge ready hostId=" + hostId +
          " url=" + pageURL + " customElement=true loadURL=function");
        return true;
      }, pageWindow, { defineAs: "__newtReady" });

      // Parent must dispose views from the old app document before this new
      // document parses and its upgraded <newt-webview> emits `create`.
      sendAsyncMessage("newt:document", { hostId: hostId, url: pageURL });

      const loader = Cc["@mozilla.org/moz/jssubscript-loader;1"]
        .getService(Ci.mozIJSSubScriptLoader);

      // loadSubScript executes with the principal associated with pageWindow.
      // Do not pass a waived Window here.
      loader.loadSubScript(PAGE_SCRIPT_URL, pageWindow, "UTF-8");
      frameLog("page subscript loaded; waiting for __newtReady url=" + pageURL);

    } catch (e) {
      injectingWindows.delete(pageWindow);
      frameLog("page bridge injection failed: " + e +
        (e && e.stack ? "\n" + e.stack : ""));
    }
  }

  function onInit(message) {
    if (!isTopLevelFrame()) return;

    const data = message && message.data ? message.data : {};
    const nextHostId = Number(data.hostId || data.webviewId || 0);
    if (!nextHostId) return;

    hostId = nextHostId;
    preloadState = String(data.preloadState || "");
    let currentURL = "";
    try { currentURL = String(content.location.href || ""); } catch (e) {}
    frameLog("init received hostId=" + hostId + " topLevel=true url=" + currentURL +
      " reason=" + String(data.reason || "initial") +
      " committedURL=" + String(data.committedURL || ""));

    // Covers the case where document-element-inserted happened before the
    // parent completed the requestInit handshake.
    try {
      if (content && content.document && content.document.documentElement) {
        installIntoPage(content, content.document);
      }
    } catch (e) {
      frameLog("init current-document install failed: " + e);
    }
  }

  function onInsertedDocument(doc, source) {
    if (!doc) return;

    let pageWindow = null;
    let url = "";
    try {
      pageWindow = doc.defaultView;
      url = getDocumentURL(doc, pageWindow);
    } catch (e) {}

    // Log BEFORE hostId and BrowsingContext filters. This distinguishes a
    // missing observer notification from an event rejected by our own filter.
    frameLog("document insertion seen source=" + source +
      " hostId=" + hostId + " url=" + url +
      " hasWindow=" + !!pageWindow + " topLevel=" + isTopLevelFrame());

    if (!hostId || !isTopLevelFrame() || !pageWindow) return;
    installIntoPage(pageWindow, doc);
  }

  function onDOMContentLoaded(event) {
    let eventURL = "";
    try { eventURL = String(event && event.target && event.target.documentURI || ""); } catch (e) {}
    frameLog("DOMContentLoaded observed hostId=" + hostId +
      " topLevel=" + isTopLevelFrame() + " url=" + eventURL);
    if (!hostId || !isTopLevelFrame()) return;
    try {
      const doc = event && event.target;
      if (doc && doc.defaultView) installIntoPage(doc.defaultView, doc);
    } catch (e) {
      frameLog("DOMContentLoaded install failed: " + e);
    }
  }

  function onPageShow(event) {
    let eventURL = "";
    try { eventURL = String(event && event.target && event.target.documentURI || ""); } catch (e) {}
    frameLog("pageshow observed hostId=" + hostId +
      " topLevel=" + isTopLevelFrame() + " url=" + eventURL);
    if (!hostId || !isTopLevelFrame()) return;
    try {
      const doc = event && event.target;
      if (doc && doc.defaultView) installIntoPage(doc.defaultView, doc);
    } catch (e) {
      frameLog("pageshow install failed: " + e);
    }
  }

  // Parent -> frame messages. A single delayed frame script may be recreated
  // after a Fission/process switch, so every top-level instance requests the
  // hostId rather than relying on one init sent to the original process.
  addMessageListener("newt:init", onInit);
  addMessageListener("newt:created", function (message) {
    const data = message && message.data ? message.data : {};
    if (Number(data.hostId) !== hostId) return;
    relayToPage("created", data);
  });
  addMessageListener("newt:commandResult", function (message) {
    const data = message && message.data ? message.data : {};
    if (Number(data.hostId) !== hostId) return;
    relayToPage("commandResult", data);
  });
  addMessageListener("newt:state", function (message) {
    const data = message && message.data ? message.data : {};
    if (Number(data.hostId) !== hostId) return;
    relayToPage("state", data);
  });

  addEventListener("DOMContentLoaded", onDOMContentLoaded, true);
  addEventListener("pageshow", onPageShow, true);
  addEventListener("DOMDocElementInserted", function (event) {
    onInsertedDocument(event && event.target, "DOMDocElementInserted");
  }, true);

  const documentElementObserver = {
    observe(subject, topic) {
      if (topic !== "document-element-inserted") return;
      onInsertedDocument(subject, "observer-service");
    }
  };

  let observerService = null;
  try {
    observerService = Cc["@mozilla.org/observer-service;1"]
      .getService(Ci.nsIObserverService);
    observerService.addObserver(documentElementObserver, "document-element-inserted", false);
    frameLog("document-element-inserted observer registered");
  } catch (e) {
    frameLog("observer registration failed: " + e);
  }

  addEventListener("unload", function (event) {
    if (event && event.target !== this) return;
    try {
      if (observerService) {
        observerService.removeObserver(documentElementObserver, "document-element-inserted");
      }
    } catch (e) {}
  }, false);

  // Request this browser's host identity after all listeners are ready. Only
  // the top-level frame asks; subframes do not create duplicate init traffic.
  if (isTopLevelFrame()) {
    try {
      sendAsyncMessage("newt:requestInit", { protocol: 4 });
      frameLog("requested host init from parent");
    } catch (e) {
      frameLog("requestInit failed: " + e);
    }
  }

  // If the delayed frame script is injected after a document already exists,
  // its insertion event has passed; requestInit -> onInit handles that case.
  try {
    if (hostId && content && content.document && content.document.documentElement) {
      installIntoPage(content, content.document);
    }
  } catch (e) {}
})();
