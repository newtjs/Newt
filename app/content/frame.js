/*
 * Newt.js frame script.
 *
 * This file is loaded with `messageManager.loadFrameScript(..., true)` into
 * every browser that belongs to a Newt.js window.  It runs in the content
 * process with chrome privileges, which is the only way to inject a sandboxed
 * `preload.js` bridge into remote (http/https) documents.
 *
 * Protocol with `chrome://newt/content/window.js`:
 *
 *   frame  -> chrome   "newt:frameGetState"   (sync)  -> exposed API string
 *   chrome -> frame    "newt:frameInstall"    { state }
 *   frame  -> chrome   "newt:frameRequest"    { id, channel, data }
 *   chrome -> frame    "newt:frameCallResult" { id, ok, result, error }
 */

(function () {
  "use strict";

  var Cu = null;
  try { Cu = Components.utils; } catch (e) { Cu = null; }

  var PAYLOAD_TAG = "__newtPayload__";
  var BYTES_TAG = "__newtBytes__";
  var nextRequestId = 1;
  var pending = new Map();
  var installedState = "";
  var installedDocument = null;
  var nextWebViewId = 0;
  var webViewsById = new Map();

  function sendToChrome(msg) {
    try { sendAsyncMessage("newt:webviewMessage", msg); } catch (e) {}
  }

  log("frame script IIFE start, location=" + String(content.location.href));

  function log() {}

  function request(channel, data) {
    return new content.Promise(function (resolve, reject) {
      var id = nextRequestId++;
      pending.set(id, { resolve: resolve, reject: reject });
      try {
        sendAsyncMessage("newt:frameRequest", {
          id: id,
          channel: channel,
          data: (data === undefined || data === null) ? "" : String(data)
        });
      } catch (e) {
        pending.delete(id);
        reject(new content.Error(String(e)));
      }
    });
  }

  addMessageListener("newt:frameCallResult", function (message) {
    var data = message.data || {};
    var entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (data.ok) {
      entry.resolve(data.result);
    } else {
      entry.reject(new content.Error(String(data.error || "Newt IPC error")));
    }
  });

  function encodeValue(value) {
    if (value === null || value === undefined) return null;
    var type = typeof value;
    if (type === "string" || type === "number" || type === "boolean") {
      return value;
    }
    if (type === "function") return String(value);
    if (value && typeof value === "object" &&
        Object.prototype.toString.call(value).indexOf("Uint8Array") >= 0) {
      var binary = "";
      for (var i = 0; i < value.length; i++) {
        binary += String.fromCharCode(value[i]);
      }
      var bytes = {};
      bytes[BYTES_TAG] = btoa(binary);
      return bytes;
    }
    if (Array.isArray(value)) return value.map(encodeValue);
    if (typeof value === "object") {
      var result = {};
      Object.keys(value).forEach(function (key) {
        result[key] = encodeValue(value[key]);
      });
      return result;
    }
    return String(value);
  }

  function encodePayload(value) {
    var result = {};
    result[PAYLOAD_TAG] = true;
    result.value = encodeValue(value);
    return JSON.stringify(result);
  }

  function decodePayload(raw) {
    if (typeof raw !== "string") return raw;
    try {
      var parsed = JSON.parse(raw);
      if (parsed && parsed[PAYLOAD_TAG]) return parsed.value;
    } catch (e) {
      return raw;
    }
    return raw;
  }

  function toContentValue(value) {
    if (value && typeof value === "object" && !Array.isArray(value) &&
        typeof value[BYTES_TAG] === "string") {
      var binary = atob(value[BYTES_TAG]);
      var bytes = new content.Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    if (Array.isArray(value)) {
      var array = new content.Array();
      value.forEach(function (item) {
        array.push(toContentValue(item));
      });
      return array;
    }
    if (value && typeof value === "object") {
      var object = new content.Object();
      Object.keys(value).forEach(function (key) {
        object[key] = toContentValue(value[key]);
      });
      return object;
    }
    return value;
  }

  function exportFunction(fn) {
    if (Cu) {
      try {
        return Cu.exportFunction(fn, content, {});
      } catch (e) {
        log("exportFunction failed: " + e);
      }
    }
    return fn;
  }

  function buildValue(descriptor) {
    if (descriptor && typeof descriptor === "object" &&
        !Array.isArray(descriptor) &&
        typeof descriptor.__newtFn === "number") {
      var id = descriptor.__newtFn;
      return exportFunction(function () {
        var args = Array.prototype.slice.call(arguments);
        return request("newt:preloadCall",
                       JSON.stringify([id, encodePayload(args)])).then(
          function (raw) {
            return toContentValue(decodePayload(raw));
          }
        );
      });
    }

    if (Array.isArray(descriptor)) {
      var array = new content.Array();
      descriptor.forEach(function (item) {
        array.push(buildValue(item));
      });
      return array;
    }

    if (descriptor && typeof descriptor === "object") {
      var object = new content.Object();
      Object.keys(descriptor).forEach(function (key) {
        object[key] = buildValue(descriptor[key]);
      });
      return object;
    }

    return descriptor;
  }

  function freezeDeep(value) {
    if (value && typeof value === "object" && typeof value !== "function") {
      Object.keys(value).forEach(function (key) {
        freezeDeep(value[key]);
      });
      try { content.Object.freeze(value); } catch (e) {}
    }
    return value;
  }

  function install(state) {
    if (!state) return;
    var scope;
    try {
      scope = content.wrappedJSObject;
    } catch (e) {
      return;
    }
    if (!scope) return;

    var document = scope.document;
    if (document && installedDocument === document) return;
    installedDocument = document;
    installedState = state;

    var exposed;
    try {
      exposed = JSON.parse(state);
    } catch (e) {
      log("invalid preload state: " + e);
      return;
    }

    Object.keys(exposed).forEach(function (key) {
      try {
        var value = freezeDeep(buildValue(exposed[key]));
        content.Object.defineProperty(scope, key, {
          value: value,
          enumerable: true,
          configurable: false,
          writable: false
        });
      } catch (e) {
        log("could not expose " + key + ": " + e);
      }
    });

    request("newt:rendererReady", "").catch(function () {});
    log("preload bridge injected into " + String(scope.location.href));
    log("calling installWebViewElement for " + String(scope.location.href));
    installWebViewElement(scope);
  }

  function installWebViewElement(scope) {
    log("installWebViewElement called, scope=" + (scope ? "exists" : "null") + 
        " customElements=" + (!!scope?.customElements) + 
        " document=" + (!!scope?.document) + 
        " installed=" + !!scope?.__newtWebViewElementInstalled +
        " location=" + String(scope?.location?.href));
    if (!scope || !scope.customElements || !scope.document) return;
    if (scope.__newtWebViewElementInstalled) {
      // Already installed, but sync for any new elements
      syncAll(scope);
      return;
    }
    scope.__newtWebViewElementInstalled = true;

    var doc = scope.document;
    var upgraded = new scope.WeakSet ? new scope.WeakSet() : null;

    function syncAll() {
      syncAll(scope);
    }

    function markUpgraded(el) {
      if (upgraded) { upgraded.add(el); return; }
      el.__newtWebViewUpgraded = true;
    }
    function isUpgraded(el) {
      if (upgraded) { return upgraded.has(el); }
      return !!el.__newtWebViewUpgraded;
    }

    function sendRect(el) {
      var id = el.__newtWebViewId;
      if (!id) return;
      var r = el.getBoundingClientRect();
      var hidden = el.hasAttribute("hidden") || el.style.display === "none" || r.width <= 0 || r.height <= 0;
      sendToChrome({
        type: "geometry",
        id: id,
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
        visible: !hidden
      });
    }

    function upgradeElement(el) {
      if (el.__newtWebViewId !== undefined) {
        sendRect(el);
        return;
      }
      if (isUpgraded(el)) return;
      markUpgraded(el);

      var id = ++nextWebViewId;
      el.__newtWebViewId = id;
      webViewsById.set(id, el);

      var target = el.wrappedJSObject || el;
      function attr(name) { return el.getAttribute(name) || ""; }

      var loadURLFn = function (url) {
        sendToChrome({ type: "loadURL", id: id, url: String(url) });
      };
      var goBackFn = function () {
        sendToChrome({ type: "goBack", id: id });
      };
      var goForwardFn = function () {
        sendToChrome({ type: "goForward", id: id });
      };
      var reloadFn = function () {
        sendToChrome({ type: "reload", id: id });
      };
      var stopFn = function () {
        sendToChrome({ type: "stop", id: id });
      };

      if (Cu && typeof Cu.exportFunction === "function") {
        Cu.exportFunction(loadURLFn, target, { defineAs: "loadURL" });
        Cu.exportFunction(goBackFn, target, { defineAs: "goBack" });
        Cu.exportFunction(goForwardFn, target, { defineAs: "goForward" });
        Cu.exportFunction(reloadFn, target, { defineAs: "reload" });
        Cu.exportFunction(stopFn, target, { defineAs: "stop" });
      } else {
        target.loadURL = loadURLFn;
        target.goBack = goBackFn;
        target.goForward = goForwardFn;
        target.reload = reloadFn;
        target.stop = stopFn;
      }
      log("upgradeElement set loadURL on target, typeof loadURL=" + typeof target.loadURL);

      try {
        scope.Object.defineProperty(target, "src", {
          get: Cu.exportFunction(function () { return attr("data-url") || attr("src"); }, scope),
          set: Cu.exportFunction(function (value) { el.setAttribute("src", String(value)); }, scope),
          configurable: true
        });
        scope.Object.defineProperty(target, "url", {
          get: Cu.exportFunction(function () { return attr("data-url"); }, scope),
          configurable: true
        });
        scope.Object.defineProperty(target, "title", {
          get: Cu.exportFunction(function () { return attr("data-title"); }, scope),
          configurable: true
        });
        scope.Object.defineProperty(target, "canGoBack", {
          get: Cu.exportFunction(function () { return attr("data-can-go-back") === "true"; }, scope),
          configurable: true
        });
        scope.Object.defineProperty(target, "canGoForward", {
          get: Cu.exportFunction(function () { return attr("data-can-go-forward") === "true"; }, scope),
          configurable: true
        });
      } catch (e) {}

      var r = el.getBoundingClientRect();
      var hidden = el.hasAttribute("hidden") || el.style.display === "none" || r.width <= 0 || r.height <= 0;
      sendToChrome({
        type: "register",
        id: id,
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
        visible: !hidden
      });

      try {
        if (scope.ResizeObserver) {
          new scope.ResizeObserver(function () { sendRect(el); }).observe(el);
        }
      } catch (e) {}
      try {
        if (scope.IntersectionObserver) {
          new scope.IntersectionObserver(function () { sendRect(el); }).observe(el);
        }
      } catch (e) {}

      var src = attr("src");
      if (src && src !== el.__newtLastAttrSrc) {
        el.__newtLastAttrSrc = src;
        loadURLFn(src);
      }
    }

    function syncAll(win) {
      var targetWin = win || scope;
      if (!targetWin || !targetWin.document || (targetWin.location && targetWin.location.href === "about:blank")) return;
      try {
        var nodes = targetWin.document.querySelectorAll("newt-webview");
        for (var i = 0; i < nodes.length; i++) {
          upgradeElement(nodes[i]);
        }
      } catch (e) {}
    }

    try {
      var sandbox = Cu.Sandbox(scope, {
        sandboxPrototype: scope,
        wantXrays: false
      });
      Cu.exportFunction(function (el) {
        upgradeElement(el);
      }, sandbox, { defineAs: "__newtUpgradeWebView" });
      Cu.exportFunction(function (el) {
        if (el && el.__newtWebViewId) {
          sendToChrome({ type: "destroy", id: el.__newtWebViewId });
          webViewsById.delete(el.__newtWebViewId);
          el.__newtWebViewId = undefined;
        }
      }, sandbox, { defineAs: "__newtDestroyWebView" });
      Cu.evalInSandbox(
        "(function () {" +
        "  if (window.customElements && window.customElements.get('newt-webview')) return;" +
        "  class NewtWebViewElement extends window.HTMLElement {" +
        "    connectedCallback() { __newtUpgradeWebView(this); }" +
        "    disconnectedCallback() { __newtDestroyWebView(this); }" +
        "    attributeChangedCallback(name, oldValue, newValue) {" +
        "      if (name === 'src' && newValue && newValue !== oldValue && typeof this.loadURL === 'function') {" +
        "        this.loadURL(newValue);" +
        "      }" +
        "    }" +
        "    static get observedAttributes() { return ['src', 'hidden', 'style', 'class']; }" +
        "  }" +
        "  window.customElements.define('newt-webview', NewtWebViewElement);" +
        "})();",
        sandbox,
        "1.8",
        "chrome://newt/content/newt-webview-define.js",
        1
      );
    } catch (e) {
      log("customElements.define via Sandbox failed: " + e);
    }
    syncAll();

    var schedule = function () { sendToChrome({ type: "rescan" }); };
    try {
      if (scope.MutationObserver) {
        new scope.MutationObserver(schedule).observe(doc.documentElement, {
          childList: true, subtree: true, attributes: true,
          attributeFilter: ["hidden", "style", "class", "src"]
        });
      }
    } catch (e) {}
    try {
      if (scope.ResizeObserver) {
        new scope.ResizeObserver(schedule).observe(doc.documentElement);
      }
    } catch (e) {}
    try {
      scope.addEventListener("scroll", schedule, true);
      scope.addEventListener("resize", schedule);
    } catch (e) {}
  }

  function requestStateAndInstall() {
    log("requestStateAndInstall called, location=" + String(content.location.href));
    try {
      installWebViewElement(content.window || content);
    } catch (e) {
      log("installWebViewElement error: " + e);
    }
    try {
      var res = sendSyncMessage("newt:frameGetState", {});
      var state = (res && res[0]) ? res[0] : "";
      if (typeof state === "string" && state) {
        install(state);
      }
    } catch (e) {}
  }

  addMessageListener("newt:frameInstall", function (message) {
    var data = message.data || {};
    if (typeof data.state === "string" && data.state) {
      install(data.state);
    } else {
      requestStateAndInstall();
    }
  });

  addMessageListener("Newt:WebViewEvent", function (message) {
    var data = message.data || {};
    var el = webViewsById.get(data.id);
    if (!el) return;
    if (typeof data.url === "string") el.setAttribute("data-url", data.url);
    if (typeof data.title === "string") el.setAttribute("data-title", data.title);
    if (typeof data.canGoBack === "boolean") el.setAttribute("data-can-go-back", String(data.canGoBack));
    if (typeof data.canGoForward === "boolean") el.setAttribute("data-can-go-forward", String(data.canGoForward));
    if (data.event === "did-finish-load") {
      try {
        el.dispatchEvent(new content.CustomEvent("did-finish-load", { detail: { url: data.url || "", title: data.title || "" } }));
      } catch (e) {}
    }
  });

  function attachDocumentListeners(win) {
    try {
      win.addEventListener("DOMContentLoaded", function () {
        log("DOMContentLoaded fired, location=" + String(win.location.href));
        requestStateAndInstall();
      }, true);
      win.addEventListener("load", function () {
        log("load fired, location=" + String(win.location.href));
        requestStateAndInstall();
      }, true);
    } catch (e) {
      log("could not attach document listeners: " + e);
    }
  }

  addEventListener("DOMWindowCreated", function (event) {
    var win = event.target && event.target.defaultView;
    if (win) {
      log("DOMWindowCreated for " + String(win.location.href));
      installWebViewElement(win);
      attachDocumentListeners(win);
    }
  }, true);

  // Also attach to current content window
  attachDocumentListeners(content);

  requestStateAndInstall();
})();
