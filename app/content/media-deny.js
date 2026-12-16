















(function NewtMediaDenyBridge() {
  "use strict";

  if (typeof Components === "undefined") {
    return;
  }

  let obsService = null;
  try {
    obsService = (typeof Services !== "undefined" && Services.obs) ? Services.obs
      : Components.classes["@mozilla.org/observer-service;1"]
          .getService(Components.interfaces.nsIObserverService);
  } catch (e) {
    return;
  }
  if (!obsService) return;

  const observer = {
    observe(subject, topic) {
      if (topic !== "getUserMedia:request" || !subject) return;
      let callID = null;
      try { callID = subject.callID; } catch (e) {}
      if (callID === null || callID === undefined) return;
      try {
        obsService.notifyObservers(null, "getUserMedia:response:deny", String(callID));
      } catch (e) {}
    }
  };
  try {
    if (Components.utils && Components.utils.generateQI) {
      observer.QueryInterface =
        Components.utils.generateQI([Components.interfaces.nsIObserver]);
    }
  } catch (e) {}

  try {
    obsService.addObserver(observer, "getUserMedia:request", false);
  } catch (e) {}
})();
