










(function NewtPageControlBridge() {
  "use strict";

  if (typeof addMessageListener !== "function" ||
      typeof sendAsyncMessage !== "function" ||
      typeof content === "undefined" ||
      typeof docShell === "undefined" ||
      typeof Components === "undefined") {
    return;
  }

  const Cu = Components.utils;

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




  function cloneResult(value, seen) {
    if (value === null || value === undefined) return null;
    const type = typeof value;
    if (type === "number") return Number.isFinite(value) ? value : null;
    if (type === "string" || type === "boolean") return value;
    if (type !== "object") return null;
    try {
      if (value.nodeType === 1 || value.nodeType === 9) return null;
    } catch (e) {}
    seen = seen || new Set();
    if (seen.has(value)) return null;
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map(function (item) { return cloneResult(item, seen); });
      }
      const out = {};
      Object.keys(value).forEach(function (key) {
        out[key] = cloneResult(value[key], seen);
      });
      return out;
    } catch (e) {
      return null;
    } finally {
      seen.delete(value);
    }
  }

  function reply(commandId, ok, result, error) {
    try {
      sendAsyncMessage("newt:pageCommandResult", {
        commandId: commandId,
        ok: !!ok,
        result: ok ? cloneResult(result) : null,
        error: ok ? null : String(error || "Page command failed")
      });
    } catch (e) {}
  }

  function pageDocument() {
    try { return content.document || null; } catch (e) { return null; }
  }

  let execSeq = 0;





  function executeInPage(code) {
    const doc = pageDocument();
    if (!doc || !doc.documentElement) throw new Error("No document to execute in");
    let principal = null;
    try { principal = doc.nodePrincipal; } catch (e) {}
    const sandbox = new Cu.Sandbox(principal, { wantXrays: true });
    delete sandbox.Components;
    delete sandbox.Ci;
    delete sandbox.Cc;
    delete sandbox.Cu;
    const win = (function () {
      try { return content.wrappedJSObject || content; } catch (e) { return content; }
    })();
    sandbox.window = win;
    sandbox.document = doc;
    try { sandbox.location = content.location; } catch (e) {}
    try { sandbox.navigator = content.navigator; } catch (e) {}
    try { sandbox.history = content.history; } catch (e) {}
    try { sandbox.localStorage = content.localStorage; } catch (e) {}
    try { sandbox.sessionStorage = content.sessionStorage; } catch (e) {}
    try { sandbox.getComputedStyle = function (el, pseudo) { return content.getComputedStyle(el, pseudo); }; } catch (e) {}
    try { sandbox.setTimeout = win.setTimeout; } catch (e) {}
    try { sandbox.clearTimeout = win.clearTimeout; } catch (e) {}
    try { sandbox.setInterval = win.setInterval; } catch (e) {}
    try { sandbox.clearInterval = win.clearInterval; } catch (e) {}
    try { delete sandbox.fetch; } catch (e) {}
    try { sandbox.fetch = function () { return win.fetch.apply(win, arguments); }; } catch (e) {}
    try { sandbox.XMLHttpRequest = win.XMLHttpRequest; } catch (e) {}
    try { sandbox.console = content.console || console; } catch (e) {}
    let result;
    try {
      result = Cu.evalInSandbox(code, sandbox);
    } catch (e) {
      const err = new Error((e && e.name ? e.name + ": " : "") + String(e && e.message ? e.message : e));
      throw err;
    }
    return result;
  }

  function applyZoom(factor) {
    const doc = pageDocument();
    if (!doc || !doc.documentElement) throw new Error("No document to zoom");
    doc.documentElement.style.zoom = String(factor);
    return true;
  }

  function readZoom() {
    const doc = pageDocument();
    if (!doc || !doc.documentElement) return 1;
    try {
      const zoom = parseFloat(content.getComputedStyle(doc.documentElement).zoom);
      return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    } catch (e) {
      return 1;
    }
  }

  function handleCommand(data) {
    const commandId = data && data.commandId;
    if (!commandId || !isTopLevelFrame()) return;
    const kind = String(data.kind || "");
    try {
      if (kind === "executeJS") {
        const code = String(data.code || "");
        let result;
        try {
          result = executeInPage(code);
        } catch (e) {
          reply(commandId, false, null,
            (e && e.name ? e.name + ": " : "") + String(e && e.message ? e.message : e));
          return;
        }
        if (result && typeof result.then === "function") {
          result.then(
            function (value) { reply(commandId, true, value, null); },
            function (err) {
              reply(commandId, false, null,
                (err && err.name ? err.name + ": " : "") + String(err && err.message ? err.message : err));
            });
        } else {
          reply(commandId, true, result, null);
        }
        return;
      }
      if (kind === "getFaviconLinks") {
        const doc = pageDocument();
        if (!doc) throw new Error("No document for favicon links");
        const urls = [];
        doc.querySelectorAll('link[rel~="icon"]').forEach(function (el) {
          const href = el.href || el.getAttribute("href") || "";
          if (href && urls.indexOf(href) === -1) urls.push(href);
        });
        reply(commandId, true, urls, null);
        return;
      }
      if (kind === "focus") {
        try { content.focus(); } catch (e) {}
        reply(commandId, true, true, null);
        return;
      }
      if (kind === "setZoom") {
        reply(commandId, true, applyZoom(Number(data.factor) || 1), null);
        return;
      }
      if (kind === "getZoom") {
        reply(commandId, true, readZoom(), null);
        return;
      }
      if (kind === "insertCSS") {
        const doc = pageDocument();
        if (!doc) throw new Error("No document for insertCSS");
        const key = String(data.key || "");
        const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
        style.setAttribute("data-newt-key", key);
        style.textContent = String(data.css || "");
        (doc.head || doc.documentElement).appendChild(style);
        reply(commandId, true, key, null);
        return;
      }
      if (kind === "removeCSS") {
        const doc = pageDocument();
        if (!doc) throw new Error("No document for removeCSS");
        const key = String(data.key || "").replace(/"/g, "");
        const el = key
          ? doc.querySelector('style[data-newt-key="' + key + '"]')
          : null;
        if (!el) {
          reply(commandId, true, false, null);
          return;
        }
        el.parentNode.removeChild(el);
        reply(commandId, true, true, null);
        return;
      }
      if (kind === "find") {
        const text = String(data.text || "");
        if (!text) {
          reply(commandId, true, { found: false }, null);
          return;
        }
        const found = content.find(
          text,
          !!data.caseSensitive,
          data.forward === false,
          true,
          false,
          true
        );
        reply(commandId, true, { found: !!found }, null);
        return;
      }
      if (kind === "stopFind") {
        try {
          const selection = content.getSelection && content.getSelection();
          if (selection) selection.removeAllRanges();
        } catch (e) {}
        reply(commandId, true, true, null);
        return;
      }
      reply(commandId, false, null, "Unknown page command: " + kind);
    } catch (e) {
      reply(commandId, false, null, String(e && e.message ? e.message : e));
    }
  }

  addMessageListener("newt:pageCommand", function (message) {
    handleCommand(message && message.data ? message.data : {});
  });
})();
