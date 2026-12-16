







(function NewtFrameBridge() {
  "use strict";

  if (typeof addMessageListener !== "function" ||
      typeof sendAsyncMessage !== "function" ||
      typeof content === "undefined" ||
      typeof docShell === "undefined" ||
      typeof Components === "undefined") {
    return;
  }

  const Cu = Components.utils;

  let exposedApi = {};
  let nextPreloadCallId = 0;
  const pendingPreloadCalls = new Map();
  const injectedWindows = new WeakSet();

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

  function cloneForIPC(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === "string" || typeof value === "number" ||
        typeof value === "boolean") return value;
    if (Array.isArray(value)) return value.map(cloneForIPC);
    if (typeof value === "object") {
      const result = {};
      Object.keys(value).forEach(function (key) {
        if (typeof value[key] !== "function") result[key] = cloneForIPC(value[key]);
      });
      return result;
    }
    return String(value);
  }

  function toPageValue(value, scope) {
    try { return Cu.cloneInto(value, scope); }
    catch (e) { return value; }
  }



  function buildExposedValue(scope, descriptor) {
    if (descriptor && typeof descriptor === "object" &&
        !Array.isArray(descriptor) &&
        typeof descriptor.__newtFn === "number") {
      const fnId = descriptor.__newtFn;
      return Cu.exportFunction(function () {
        const args = Array.from(arguments).map(cloneForIPC);
        const callId = ++nextPreloadCallId;
        return new scope.Promise(function (resolve, reject) {
          pendingPreloadCalls.set(callId, { resolve: resolve, reject: reject, scope: scope });
          try {
            sendAsyncMessage("newt:preloadCall", JSON.stringify({
              callId: callId,
              fnId: fnId,
              args: args
            }));
          } catch (e) {
            pendingPreloadCalls.delete(callId);
            reject(new scope.Error(String(e)));
          }
        });
      }, scope);
    }
    if (Array.isArray(descriptor)) {
      const array = Cu.cloneInto([], scope);
      descriptor.forEach(function (value, index) {
        Object.defineProperty(array, String(index), {
          value: buildExposedValue(scope, value),
          enumerable: true,
          configurable: true,
          writable: true
        });
      });
      return array;
    }
    if (descriptor && typeof descriptor === "object") {
      const object = Cu.cloneInto({}, scope);
      Object.keys(descriptor).forEach(function (key) {
        Object.defineProperty(object, key, {
          value: buildExposedValue(scope, descriptor[key]),
          enumerable: true,
          configurable: true,
          writable: true
        });
      });
      return object;
    }
    return descriptor;
  }

  function installExposedApi() {
    if (!isTopLevelFrame()) return;
    if (!exposedApi || typeof exposedApi !== "object" || Array.isArray(exposedApi)) return;


    if (Object.keys(exposedApi).length === 0) return;

    let pageWindow = null;
    let pageURL = "";
    try {
      pageWindow = content;
      pageURL = String(content.document && content.document.documentURI ||
                       content.location && content.location.href || "");
    } catch (e) {
      return;
    }
    if (!pageWindow || !pageWindow.document || !pageWindow.document.documentElement) return;

    if (pageURL.indexOf("resource://newt-app/") !== 0) return;
    if (injectedWindows.has(pageWindow)) return;
    injectedWindows.add(pageWindow);

    const scope = pageWindow.wrappedJSObject || pageWindow;
    try {
      Object.keys(exposedApi).forEach(function (key) {
        Object.defineProperty(scope, key, {
          value: buildExposedValue(scope, exposedApi[key]),
          enumerable: true,
          configurable: true,
          writable: false
        });
      });
      frameLog("preload API installed keys=" + Object.keys(exposedApi).join(","));
      sendAsyncMessage("newt:ready", { url: pageURL });
    } catch (e) {
      frameLog("preload API install failed: " + e);
    }
  }

  function applyPreloadState(raw) {
    try {
      exposedApi = JSON.parse(String(raw || "{}")) || {};
    } catch (e) {
      exposedApi = {};
    }
    installExposedApi();
  }

  addMessageListener("newt:init", function (message) {
    const data = message && message.data ? message.data : {};
    applyPreloadState(data.preloadState);
  });

  addMessageListener("newt:preloadState", function (message) {
    const data = message && message.data ? message.data : {};
    applyPreloadState(data.preloadState);
  });

  addMessageListener("newt:preloadCallResult", function (message) {
    const data = message && message.data ? message.data : {};
    const callId = Number(data.callId);
    const pending = pendingPreloadCalls.get(callId);
    if (!pending) return;
    pendingPreloadCalls.delete(callId);
    try {
      if (data.ok) pending.resolve(toPageValue(data.result, pending.scope));
      else pending.reject(new pending.scope.Error(String(data.error || "Preload call failed")));
    } catch (e) {
      frameLog("preloadCallResult delivery failed: " + e);
    }
  });


  addEventListener("DOMContentLoaded", installExposedApi, true);
  addEventListener("pageshow", installExposedApi, true);


  if (isTopLevelFrame()) {
    try {
      sendAsyncMessage("newt:requestInit", { protocol: 4 });
    } catch (e) {
      frameLog("requestInit failed: " + e);
    }
    installExposedApi();
  }
})();
