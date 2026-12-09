/*
 * Newt.js page-realm Custom Element.
 * Loaded by the privileged frame script with loadSubScript(..., pageWindow).
 * This file intentionally contains no Components/XPCOM/frame-script APIs.
 */
(function NewtWebViewPageBridge() {
  "use strict";

  const pageWindow = window;
  const pageDocument = document;
  const registry = pageWindow.customElements;

  if (!registry || !pageWindow.HTMLElement) {
    throw new Error("Custom Elements API is unavailable in the app document");
  }

  const existing = registry.get("newt-webview");
  if (existing) {
    if (typeof existing.prototype.loadURL !== "function") {
      throw new Error("An incompatible newt-webview Custom Element is already registered");
    }
    if (typeof pageWindow.__newtReady === "function") pageWindow.__newtReady();
    return;
  }

  if (typeof pageWindow.__newtPost !== "function" ||
      typeof pageWindow.__newtReady !== "function") {
    throw new Error("Newt page bridge functions were not exported into the page global");
  }

  const instances = new Map();
  let nextElementId = 0;

  function sendToHost(type, payload) {
    if (typeof pageWindow.__newtPost !== "function") {
      throw new Error("Newt frame bridge is not connected");
    }
    return pageWindow.__newtPost(type, JSON.stringify(payload || {}));
  }

  function visibleAndRect(element) {
    const rect = element.getBoundingClientRect();
    let visible = rect.width >= 1 && rect.height >= 1;
    try {
      const style = pageWindow.getComputedStyle(element);
      visible = visible && style.display !== "none" &&
        style.visibility !== "hidden" && Number(style.opacity || 1) !== 0;
    } catch (e) {}
    return {
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      visible: visible
    };
  }

  function resolveURL(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    try { return new pageWindow.URL(raw, pageDocument.baseURI).href; }
    catch (e) { return raw; }
  }

  // Install the parent-message listener before define(), because define()
  // upgrades any matching elements already present in a document.
  pageWindow.addEventListener("newt:parent-message", function (event) {
    let data;
    try { data = JSON.parse(String(event.detail || "{}")); }
    catch (e) { return; }

    const element = instances.get(String(data.elementId || ""));
    if (!element) return;

    if (data.kind === "created") {
      if (data.ok === false) {
        element.dispatchEvent(new pageWindow.CustomEvent("error", {
          detail: { message: String(data.error || "Could not create webview") }
        }));
        return;
      }
      element._newtViewId = data.viewId;
      element._applyRemoteState(data);
      element.dispatchEvent(new pageWindow.CustomEvent("did-attach", { detail: data }));
      return;
    }

    if (data.kind === "commandResult") {
      const commandId = String(data.commandId || "");
      const pending = element._newtPending.get(commandId);
      if (!pending) return;
      element._newtPending.delete(commandId);
      if (data.ok) pending.resolve(data.result);
      else pending.reject(new Error(String(data.error || "Webview command failed")));
      return;
    }

    if (data.kind === "state") {
      element._applyRemoteState(data);
      element.dispatchEvent(new pageWindow.CustomEvent(
        String(data.event || "state-changed"), { detail: data }
      ));
    }
  }, false);

  class NewtWebView extends pageWindow.HTMLElement {
    static get observedAttributes() { return ["src"]; }

    constructor() {
      super();
      this._newtElementId = "nwv-" + Date.now().toString(36) + "-" +
        (++nextElementId).toString(36);
      this._newtViewId = null;
      this._newtCreated = false;
      this._newtPending = new Map();
      this._newtCommandSequence = 0;
      this._newtState = {
        url: "",
        title: "",
        canGoBack: false,
        canGoForward: false
      };
      this._newtResizeObserver = null;
      this._newtGeometryListener = this._sendGeometry.bind(this);
    }

    connectedCallback() {
      instances.set(this._newtElementId, this);
      if (!this._newtCreated) {
        this._newtCreated = true;
        const geometry = visibleAndRect(this);
        let userAgent = "";
        try { userAgent = this.getAttribute("useragent") || ""; } catch (e) {}
        sendToHost("create", {
          elementId: this._newtElementId,
          rect: geometry.rect,
          visible: geometry.visible,
          src: resolveURL(this.getAttribute("src") || ""),
          userAgent: userAgent
        });
      } else {
        this._sendGeometry();
      }
      this._observeGeometry();
    }

    disconnectedCallback() {
      this._stopObservingGeometry();
      instances.delete(this._newtElementId);
      if (this._newtCreated) {
        try { sendToHost("destroy", { elementId: this._newtElementId }); } catch (e) {}
      }
      this._newtCreated = false;
      for (const pending of this._newtPending.values()) {
        pending.reject(new Error("<newt-webview> was detached"));
      }
      this._newtPending.clear();
    }

    attributeChangedCallback(name, oldValue, newValue) {
      if (name === "src" && oldValue !== newValue && this.isConnected &&
          this._newtCreated && newValue) {
        this.loadURL(resolveURL(newValue)).catch(function () {});
      }
    }

    get src() { return this.getAttribute("src") || ""; }
    set src(value) { this.setAttribute("src", String(value || "")); }
    get url() { return this._newtState.url; }
    get title() { return this._newtState.title; }
    canGoBack() { return !!this._newtState.canGoBack; }
    canGoForward() { return !!this._newtState.canGoForward; }

    loadURL(url) { return this._command("loadURL", { url: resolveURL(url) }); }
    goBack() { return this._command("goBack"); }
    goForward() { return this._command("goForward"); }
    reload() { return this._command("reload"); }
    stop() { return this._command("stop"); }

    _command(type, extra) {
      if (!this._newtCreated || !this.isConnected) {
        return Promise.reject(new Error("<newt-webview> is not connected"));
      }
      const commandId = this._newtElementId + ":" + (++this._newtCommandSequence);
      const payload = Object.assign({
        elementId: this._newtElementId,
        commandId: commandId
      }, extra || {});

      const self = this;
      return new Promise(function (resolve, reject) {
        self._newtPending.set(commandId, { resolve: resolve, reject: reject });
        let sent = false;
        try { sent = sendToHost(type, payload); }
        catch (e) { reject(e); }
        if (!sent) {
          self._newtPending.delete(commandId);
          reject(new Error("Could not send webview command: " + type));
        }
      });
    }

    _sendGeometry() {
      if (!this._newtCreated || !this.isConnected) return;
      const geometry = visibleAndRect(this);
      try {
        sendToHost("geometry", {
          elementId: this._newtElementId,
          rect: geometry.rect,
          visible: geometry.visible
        });
      } catch (e) {}
    }

    _observeGeometry() {
      this._stopObservingGeometry();
      try {
        if (typeof pageWindow.ResizeObserver === "function") {
          this._newtResizeObserver = new pageWindow.ResizeObserver(this._newtGeometryListener);
          this._newtResizeObserver.observe(this);
        }
      } catch (e) {}
      pageWindow.addEventListener("resize", this._newtGeometryListener, true);
      pageWindow.addEventListener("scroll", this._newtGeometryListener, true);
      this._sendGeometry();
    }

    _stopObservingGeometry() {
      try {
        if (this._newtResizeObserver) this._newtResizeObserver.disconnect();
      } catch (e) {}
      this._newtResizeObserver = null;
      pageWindow.removeEventListener("resize", this._newtGeometryListener, true);
      pageWindow.removeEventListener("scroll", this._newtGeometryListener, true);
    }

    _applyRemoteState(data) {
      if (typeof data.url === "string") this._newtState.url = data.url;
      if (typeof data.title === "string") this._newtState.title = data.title;
      if (typeof data.canGoBack === "boolean") this._newtState.canGoBack = data.canGoBack;
      if (typeof data.canGoForward === "boolean") this._newtState.canGoForward = data.canGoForward;
      this.setAttribute("data-url", this._newtState.url);
      this.setAttribute("data-title", this._newtState.title);
      this.setAttribute("data-can-go-back", String(this._newtState.canGoBack));
      this.setAttribute("data-can-go-forward", String(this._newtState.canGoForward));
    }
  }

  registry.define("newt-webview", NewtWebView);

  // This callback is exported by the privileged frame script. It reports that
  // the definition has been made in this exact page realm.
  pageWindow.__newtReady();
})();
