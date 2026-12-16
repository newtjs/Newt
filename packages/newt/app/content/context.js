










(function NewtContextMenuBridge() {
  "use strict";

  if (typeof addEventListener !== "function" ||
      typeof sendAsyncMessage !== "function" ||
      typeof content === "undefined" ||
      typeof docShell === "undefined") {
    return;
  }

  const MAX_STRING = 4096;
  const MAX_SELECTION = 64 * 1024;
  const MAX_NAME = 160;

  function safeString(value, max) {
    if (value === null || value === undefined) return "";
    let text = String(value);
    const limit = Number(max) > 0 ? Number(max) : MAX_STRING;
    if (text.length > limit) text = text.slice(0, limit);

    text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
    return text;
  }

  function finiteNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : (fallback || 0);
  }

  function urlConstructor() {
    try { if (content && content.URL) return content.URL; } catch (e) {}
    try { if (typeof URL === "function") return URL; } catch (e) {}
    return null;
  }

  function absoluteURL(value, base) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    const URLCtor = urlConstructor();
    try {
      if (URLCtor) return new URLCtor(raw, base).href;
    } catch (e) {}
    return raw.slice(0, MAX_STRING);
  }

  function isTopLevelFrame() {
    try {
      const bc = docShell.browsingContext;
      if (bc) return bc.parent === null;
    } catch (e) {}
    try { return docShell.sameTypeParent == null; } catch (e) {}
    try { return docShell.sameTypeRootTreeItem === docShell; } catch (e) { return false; }
  }

  function frameIdentifier() {
    try {
      const bc = docShell.browsingContext;
      if (bc) return finiteNumber(bc.id, 0);
    } catch (e) {}
    return 0;
  }

  function closestElement(target, selector) {
    if (!target || typeof target.closest !== "function") return null;
    try { return target.closest(selector); }
    catch (e) { return null; }
  }

  function menuSourceType(event) {
    const source = finiteNumber(event && event.inputSource, 0);
    if (source === 1) return "mouse";
    if (source === 2) return "keyboard";
    if (source === 3) return "touch";
    if (source === 4) return "pen";
    return "none";
  }

  function formControlType(target, isEditable) {
    if (!target || !isEditable) return "none";
    const tag = String(target.tagName || "").toLowerCase();
    if (tag === "textarea") return "text-area";
    if (tag === "select") return target.multiple ? "select-multiple" : "select-one";
    if (target.isContentEditable) return "contenteditable";
    if (tag === "input") {
      const type = safeString(target.type || "text", MAX_NAME).toLowerCase();
      const known = ["text", "password", "email", "number", "search", "tel", "url",
                     "date", "time", "datetime-local", "month", "week", "color",
                     "file", "checkbox", "radio", "range"];
      return known.indexOf(type) >= 0 ? type : "input-" + type;
    }
    return "none";
  }

  function editableInfo(target, doc) {
    if (!target) return { isEditable: false, spellcheckEnabled: false };
    const tag = String(target.tagName || "").toLowerCase();
    let isEditable = false;
    try { isEditable = !!target.isContentEditable; } catch (e) {}
    if (!isEditable && (tag === "input" || tag === "textarea")) {
      isEditable = !target.disabled && !target.readOnly;
    }
    if (!isEditable) {
      try { isEditable = String(doc.designMode || "off").toLowerCase() === "on"; }
      catch (e) {}
    }
    let spellcheckEnabled = false;
    if (isEditable) {
      try { spellcheckEnabled = target.spellcheck !== false; } catch (e) {}
    }
    return { isEditable: isEditable, spellcheckEnabled: spellcheckEnabled };
  }

  function editFlags(doc) {
    const commands = {
      canUndo: "cmd_undo",
      canRedo: "cmd_redo",
      canCut: "cmd_cut",
      canCopy: "cmd_copy",
      canPaste: "cmd_paste",
      canDelete: "cmd_delete",
      canSelectAll: "cmd_selectAll"
    };
    const flags = {
      canUndo: false, canRedo: false, canCut: false, canCopy: false,
      canPaste: false, canDelete: false, canSelectAll: false
    };
    Object.keys(commands).forEach(function (key) {
      try { flags[key] = !!doc.queryCommandEnabled(commands[key]); }
      catch (e) {}
    });
    return flags;
  }








  function mediaInfo(target, base) {
    const media = closestElement(target, "img, video, audio, canvas");
    const result = {
      srcURL: "",
      mediaType: "none",
      hasImageContents: false,
      mediaFlags: { inError: false, isPaused: false, isMuted: false, isLooping: false }
    };
    if (!media) return result;

    const tag = String(media.tagName || "").toLowerCase();
    if (tag === "img") result.mediaType = "image";
    else if (tag === "video") result.mediaType = "video";
    else if (tag === "audio") result.mediaType = "audio";
    else if (tag === "canvas") result.mediaType = "canvas";
    else return result;

    try { result.srcURL = absoluteURL(media.currentSrc || media.src, base); } catch (e) {}
    if (tag === "img") {
      try { result.hasImageContents = media.naturalWidth > 0 && media.naturalHeight > 0; }
      catch (e) {}
    }
    if (tag === "video" || tag === "audio") {
      try { result.mediaFlags.inError = !!media.error; } catch (e) {}
      try { result.mediaFlags.isPaused = !!media.paused; } catch (e) {}
      try { result.mediaFlags.isMuted = !!media.muted; } catch (e) {}
      try { result.mediaFlags.isLooping = !!media.loop; } catch (e) {}
    }
    return result;
  }

  function suggestedFilename(url, anchor) {
    if (anchor) {
      try {
        const download = safeString(anchor.getAttribute("download"), MAX_NAME);
        if (download) return download;
      } catch (e) {}
    }
    if (!url) return "";
    const URLCtor = urlConstructor();
    try {
      if (URLCtor) {
        const pathname = new URLCtor(url).pathname;
        const name = decodeURIComponent(pathname.split("/").pop() || "");
        return safeString(name, MAX_NAME);
      }
    } catch (e) {}
    return safeString(url.split("/").pop() || "", MAX_NAME);
  }

  function collectParams(event) {
    const doc = content && content.document ? content.document : null;
    if (!doc) return null;

    const target = event && event.target ? event.target : null;
    const base = doc.documentURI || doc.URL || "";
    const anchor = closestElement(target, "a[href], area[href]");
    const media = mediaInfo(target, base);
    const editable = editableInfo(target, doc);
    let selectionText = "";
    try { selectionText = safeString(content.getSelection().toString(), MAX_SELECTION); }
    catch (e) {}

    const linkURL = anchor ? absoluteURL(anchor.href, base) : "";
    const params = {
      x: finiteNumber(event.clientX, 0),
      y: finiteNumber(event.clientY, 0),
      screenX: finiteNumber(event.screenX, 0),
      screenY: finiteNumber(event.screenY, 0),
      menuSourceType: menuSourceType(event),

      linkURL: linkURL,
      linkText: anchor ? safeString(anchor.textContent, MAX_STRING).trim() : "",
      linkProtocol: anchor ? safeString(anchor.protocol, MAX_NAME) : "",
      pageURL: "",
      frameURL: safeString(base, MAX_STRING),

      srcURL: media.srcURL,
      mediaType: media.mediaType,
      hasImageContents: media.hasImageContents,
      mediaFlags: media.mediaFlags,

      titleText: "",
      altText: "",
      suggestedFilename: suggestedFilename(linkURL || media.srcURL, anchor),
      referrerPolicy: anchor ? safeString(anchor.referrerPolicy, MAX_NAME) : "",

      selectionText: selectionText,
      isEditable: editable.isEditable,
      spellcheckEnabled: editable.spellcheckEnabled,
      formControlType: formControlType(target, editable.isEditable),
      editFlags: editFlags(doc),
      frameCharset: safeString(doc.characterSet, MAX_NAME),


      frameId: frameIdentifier(),
      isTopLevelFrame: isTopLevelFrame(),
      target: null
    };

    try {
      const labelled = closestElement(target, "img, video, audio, canvas, a, area");
      if (labelled) {
        params.titleText = safeString(labelled.title, MAX_STRING);
        params.altText = safeString(labelled.alt, MAX_STRING);
      }
    } catch (e) {}

    return params;
  }

  function onContextMenu(event) {

    if (!event || event.isTrusted !== true) return;



    try { event.preventDefault(); } catch (e) {}

    let params = null;
    try { params = collectParams(event); }
    catch (e) { return; }
    if (!params) return;

    try {
      sendAsyncMessage("newt:contextmenu", {
        params: params,
        frameId: params.frameId,
        frameURL: params.frameURL,
        isTopLevelFrame: params.isTopLevelFrame
      });
    } catch (e) {}
  }

  addEventListener("contextmenu", onContextMenu, true);

  addEventListener("unload", function (event) {
    if (event && event.target !== this) return;
    try { removeEventListener("contextmenu", onContextMenu, true); }
    catch (e) {}
  }, false);
})();
