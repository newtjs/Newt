

(function () {
  "use strict";

  function env(name, fallback) {
    try {
      const s = Components.classes["@mozilla.org/process/environment;1"]
                          .getService(Components.interfaces.nsIEnvironment);
      const v = s.get(name);
      return (v === null || v === undefined || v === "") ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  window.addEventListener("load", function () {
    try {
      const width = parseInt(env("NEWT_WIN_WIDTH", "1024"), 10);
      const height = parseInt(env("NEWT_WIN_HEIGHT", "768"), 10);
      const features = "chrome,titlebar=no,width=" +
                       (width > 0 ? width : 1024) +
                       ",height=" + (height > 0 ? height : 768);

      dump("[NewtJS] Opening frameless window: " + features + "\n");
      window.openDialog("chrome://newt/content/window.xhtml",
                        "newt:main", features);
      window.close();
    } catch (e) {
      dump("[NewtJS FATAL ERROR] bootstrap: " + e + "\n");
    }
  });
})();
