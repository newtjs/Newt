pref("toolkit.defaultChromeURI", "chrome://newt/content/window.xhtml");
pref("browser.chromeURL", "chrome://newt/content/window.xhtml");
pref("toolkit.singletonWindowType", "newt:main");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");
pref("browser.startup.homepage_override.mstone", "ignore");

// Local (resource://, file://) documents must be able to reference remote
// stylesheets, images and fetch() endpoints.
pref("security.fileuri.strict_origin_policy", false);
pref("network.http.referer.XOriginPolicy", 0);
pref("network.http.referer.XOriginTrimmingPolicy", 0);
pref("permissions.default.image", 1);

// Remote (http/https) content loaded through <browser> or win.loadURL()
// requires the content process to be available.
pref("browser.tabs.remote.autostart", true);
pref("browser.tabs.remote.autostart.2", true);
pref("fission.autostart", true);
pref("dom.ipc.processCount", 8);

// También útil para ver console.log() del content process en la terminal
pref("devtools.console.stdout.content", true);

// Newt.js is used for local development and intranet apps as much as for
// HTTPS sites, so never silently upgrade or block plain HTTP.
pref("dom.security.https_only_mode", false);
pref("security.mixed_content.block_active_content", false);
pref("security.mixed_content.block_display_content", false);
pref("privacy.trackingprotection.enabled", false);
pref("privacy.trackingprotection.socialtracking.enabled", false);
pref("devtools.console.stdout.chrome", true);
pref("browser.dom.window.dump.enabled", true);
pref("general.useragent.override", "Mozilla/5.0 (X11; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0");
