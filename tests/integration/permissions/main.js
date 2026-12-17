'use strict';

const { app, BrowserWindow, WebContentsView, session } = require('newt');

const BASE = 'http://127.0.0.1:' + (process.env.NAV_PORT || '18766');
const MODE = process.env.PERM_MODE || 'write';
const results = [];
function check(name, ok, detail) {
  results.push(!!ok);
  console.log('[PERM] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function loadAndWait(wc, url) {



  for (let attempt = 0; attempt < 2; attempt++) {
    const done = new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('load timeout')), 45000); wc.once('did-finish-load', () => { clearTimeout(t); res(); }); });
    await wc.loadURL(url).catch(() => {});
    try { await done; await sleep(300); return; } catch (e) { if (attempt === 1) throw e; }
  }
}
async function rejects(p) {
  try { await p; return null; } catch (e) { return e; }
}
function throwsSync(fn) {
  try { fn(); return null; } catch (e) { return e; }
}
async function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(label + ' timed out after ' + ms + 'ms')), ms); });
  try { return await Promise.race([promise, timeout]); } finally { clearTimeout(timer); }
}






async function execRetry(wc, code) {
  try {
    return await wc.executeJavaScript(code);
  } catch (e) {

    if (e && /expired/.test(String(e.message || e))) {
      await sleep(600);
      return wc.executeJavaScript(code);
    }
    throw e;
  }
}
async function pollLocal(wc, key, ms) {
  const end = Date.now() + (ms || 20000);
  let consecutiveErrors = 0;
  while (Date.now() < end) {
    try {
      const v = await wc.executeJavaScript('localStorage.getItem(' + JSON.stringify(key) + ')');
      consecutiveErrors = 0;
      if (v && v !== 'pending') return v;
    } catch (e) {
      if (++consecutiveErrors > 5) return '__error__:' + String((e && e.message) || e);
    }
    await sleep(200);
  }
  return null;
}
async function geoStart(wc) {
  return execRetry(wc, `(function () {
    var i = Number(localStorage.getItem('__geoIdx') || 0);
    localStorage.setItem('__geoIdx', String(i + 1));
    localStorage.setItem('__geoRes' + i, 'pending');
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        localStorage.setItem('__geoRes' + i, JSON.stringify({
          ok: true, code: 0,
          lat: pos.coords.latitude, lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy
        }));
      },
      function (e) { localStorage.setItem('__geoRes' + i, JSON.stringify({ ok: false, code: e.code, message: String(e.message || '') })); },
      { timeout: 15000 });
    return i; })()`);
}
async function geoResult(wc, idx, ms) {
  const raw = await pollLocal(wc, '__geoRes' + idx, ms);
  if (raw === null) return { ok: false, code: -2, message: 'still pending' };
  if (typeof raw === 'string' && raw.indexOf('__error__:') === 0) {
    return { ok: false, code: -1, message: raw.slice('__error__:'.length) };
  }
  try { return JSON.parse(raw); } catch (e) { return { ok: false, code: -3, message: 'unparseable: ' + raw }; }
}
async function geoOnce(wc, ms) {
  const idx = await geoStart(wc);
  return geoResult(wc, idx, ms);
}
function validPosition(r) {
  return !!r && r.ok === true &&
    typeof r.lat === 'number' && Number.isFinite(r.lat) && r.lat >= -90 && r.lat <= 90 &&
    typeof r.lng === 'number' && Number.isFinite(r.lng) && r.lng >= -180 && r.lng <= 180 &&
    typeof r.accuracy === 'number' && Number.isFinite(r.accuracy) && r.accuracy >= 0;
}
async function notifyOnce(wc, ms) {
  await execRetry(wc, `(function () {
    localStorage.setItem('__notifRes', 'pending');
    window.Notification.requestPermission().then(function (s) {
      localStorage.setItem('__notifRes', String(s));
    }, function (e) { localStorage.setItem('__notifRes', 'error'); });
    return 'started'; })()`);
  const v = await pollLocal(wc, '__notifRes', ms);
  return v === null ? 'pending' : v;
}
async function mediaOnce(wc, kind, ms) {
  const c = kind === 'cam' ? '{ video: true }' : '{ audio: true }';
  await execRetry(wc, `(function () {
    localStorage.setItem('__mediaRes', 'pending');
    function done(obj) { localStorage.setItem('__mediaRes', JSON.stringify(obj)); }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      done({ ok: false, name: 'NoMediaDevices', message: 'mediaDevices unavailable' });
      return 'started';
    }
    navigator.mediaDevices.getUserMedia(${c}).then(function (st) {
      st.getTracks().forEach(function (t) { t.stop(); });
      done({ ok: true, name: '' });
    }).catch(function (e) { done({ ok: false, name: String((e && e.name) || 'Error'), message: String((e && e.message) || e) }); });
    return 'started'; })()`);
  const raw = await pollLocal(wc, '__mediaRes', ms);
  if (raw === null) return { ok: false, name: 'Pending', message: 'still pending' };
  if (typeof raw === 'string' && raw.indexOf('__error__:') === 0) {
    return { ok: false, name: 'Error', message: raw.slice('__error__:'.length) };
  }
  try { return JSON.parse(raw); } catch (e) { return { ok: false, name: 'Error', message: 'unparseable: ' + raw }; }
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 640, title: 'Permissions Probe', frame: true });
  win.loadFile('src/index.html');

  async function makeView(sess) {
    const view = new WebContentsView({ session: sess });
    view.setBounds({ x: 0, y: 0, width: 900, height: 640 });
    await win.contentView.addChildView(view).catch(() => {});
    await loadAndWait(view.webContents, BASE + '/permissions.html');
    return view;
  }

  if (MODE === 'write') {
    const def = session.defaultSession;
    const sessA = session.fromPartition('persist:perm-a');
    const sessB = session.fromPartition('temp:perm-b');

    check('default geo unknown', (await def.permissions.get(BASE, 'geo')) === 'prompt', '');
    await def.permissions.set(BASE, 'geolocation', 'granted');
    check('set via alias readable via key', (await def.permissions.get(BASE, 'geo')) === 'granted', '');
    await def.permissions.set(BASE, 'notifications', 'denied');
    check('notifications alias maps to desktop-notification',
      (await def.permissions.get(BASE, 'desktop-notification')) === 'denied', '');

    check('isolation default->A', (await sessA.permissions.get(BASE, 'geo')) === 'prompt', 'A uci=' + sessA.userContextId);
    await sessA.permissions.set(BASE, 'geo', 'denied');
    check('A own decision denied', (await sessA.permissions.get(BASE, 'geo')) === 'denied', '');
    check('isolation A->default unchanged', (await def.permissions.get(BASE, 'geo')) === 'granted', '');
    check('isolation temp B prompt', (await sessB.permissions.get(BASE, 'geo')) === 'prompt', '');

    check('different origin independent',
      (await def.permissions.get('https://example.com', 'geo')) === 'prompt', '');

    check('remove existing returns true', (await def.permissions.remove(BASE, 'geo')) === true, '');
    check('after remove back to prompt', (await def.permissions.get(BASE, 'geo')) === 'prompt', '');
    check('remove again returns false', (await def.permissions.remove(BASE, 'geo')) === false, '');

    await sessA.permissions.set(BASE, 'geo', 'prompt');
    check('set prompt clears decision', (await sessA.permissions.get(BASE, 'geo')) === 'prompt', '');

    const eType = await rejects(def.permissions.get(BASE, 'camera'));
    check('unsupported type camera rejected', eType instanceof TypeError, String(eType && eType.message));
    const eType2 = await rejects(def.permissions.get(BASE, 'autoplay-media'));
    check('unsupported type autoplay rejected', eType2 instanceof TypeError, String(eType2 && eType2.message));
    const eOrigin = await rejects(def.permissions.get('not a url', 'geo'));
    check('invalid origin rejected', eOrigin instanceof TypeError, String(eOrigin && eOrigin.message));
    const eOrigin2 = await rejects(def.permissions.get('ftp://example.com', 'geo'));
    check('non-http origin rejected', eOrigin2 instanceof TypeError, String(eOrigin2 && eOrigin2.message));
    const eDecision = await rejects(def.permissions.set(BASE, 'geo', 'maybe'));
    check('invalid decision rejected', eDecision instanceof TypeError, String(eDecision && eDecision.message));
    const eHandler = throwsSync(() => def.setPermissionRequestHandler('nope'));
    check('non-function handler throws', eHandler instanceof TypeError, String(eHandler && eHandler.message));
    const eTimeout = throwsSync(() => def.setPermissionRequestHandler(() => true, { timeoutMs: 5 }));
    check('invalid timeoutMs throws', eTimeout instanceof TypeError, String(eTimeout && eTimeout.message));


    await sessA.permissions.set(BASE, 'geo', 'granted');
    await sessA.permissions.set(BASE, 'desktop-notification', 'granted');
    await def.permissions.set(BASE, 'geo', 'denied');
  } else if (MODE === 'verify') {
    const def = session.defaultSession;
    const sessA = session.fromPartition('persist:perm-a');
    const sessB = session.fromPartition('temp:perm-b');
    check('persisted A geo granted after restart', (await sessA.permissions.get(BASE, 'geo')) === 'granted', 'A uci=' + sessA.userContextId);
    check('persisted A notifications granted after restart',
      (await sessA.permissions.get(BASE, 'desktop-notification')) === 'granted', '');
    check('persisted default geo denied after restart', (await def.permissions.get(BASE, 'geo')) === 'denied', '');
    check('persisted default notifications denied (left by write run)',
      (await def.permissions.get(BASE, 'desktop-notification')) === 'denied', '');
    check('isolation after restart (B prompt)', (await sessB.permissions.get(BASE, 'geo')) === 'prompt', '');


    const vA = await makeView(sessA);
    const vD = await makeView(def);
    const geoA = await geoOnce(vA.webContents, 25000);
    const geoD = await geoOnce(vD.webContents, 15000);
    check('persisted grant applies to real geo request after restart (A)',
      validPosition(geoA), JSON.stringify(geoA));
    check('persisted deny applies to real geo request after restart (default)',
      geoD && geoD.ok === false && geoD.code === 1, JSON.stringify(geoD));
  } else if (MODE === 'live') {



    const work = session.fromPartition('persist:work');
    const def = session.defaultSession;
    await def.permissions.set(BASE, 'geo', 'prompt');
    await work.permissions.set(BASE, 'geo', 'granted');
    const vWork = await makeView(work);
    const vDef = await makeView(def);
    const workRes = await geoOnce(vWork.webContents, 25000);
    const defRes = await geoOnce(vDef.webContents, 15000);
    check('iso: work grant applies to work requests',
      workRes && workRes.ok === true, JSON.stringify(workRes));
    check('iso: work grant does NOT apply to default requests',
      defRes && defRes.ok === false && defRes.code === 1, JSON.stringify(defRes));
    await def.permissions.set(BASE, 'geo', 'granted');
    await work.permissions.set(BASE, 'geo', 'prompt');
    const defRes2 = await geoOnce(vDef.webContents, 25000);
    const workRes2 = await geoOnce(vWork.webContents, 15000);
    check('iso: default grant applies to default requests',
      defRes2 && defRes2.ok === true, JSON.stringify(defRes2));
    check('iso: default grant does NOT apply to work requests',
      workRes2 && workRes2.ok === false && workRes2.code === 1, JSON.stringify(workRes2));


    const sNoHandler = session.fromPartition('temp:perm-live-none');
    const v1 = await makeView(sNoHandler);
    const denyDefault = await geoOnce(v1.webContents, 15000);
    check('geo without handler denied (code 1)', denyDefault && denyDefault.ok === false && denyDefault.code === 1,
      JSON.stringify(denyDefault));


    const sGeoAllow = session.fromPartition('temp:perm-live-geo');
    const geoInfos = [];
    sGeoAllow.setPermissionRequestHandler((info) => { geoInfos.push(info); return true; });
    const v2 = await makeView(sGeoAllow);
    await sleep(800);
    const allowRes = await geoOnce(v2.webContents, 25000);
    check('geo handler info serializable+routed',
      geoInfos.length === 1 && geoInfos[0].origin === BASE &&
      geoInfos[0].permission === 'geo' && geoInfos[0].type === 'geolocation' &&
      geoInfos[0].userContextId === sGeoAllow.userContextId &&
      geoInfos[0].partition === sGeoAllow.partition, JSON.stringify(geoInfos[0] || {}));
    check('geo allowed reaches provider (not permission-denied)',
      allowRes && !(allowRes.ok === false && allowRes.code === 1), JSON.stringify(allowRes));
    const geoCalls = Number(await v2.webContents.executeJavaScript("localStorage.getItem('__geoIdx') || 0"));
    check('geo page callback exactly once', geoCalls === 1, 'calls=' + geoCalls);


    const sGeoDeny = session.fromPartition('temp:perm-live-geodeny');
    let denyCalls = 0;
    sGeoDeny.setPermissionRequestHandler(() => { denyCalls++; return false; });
    const v3 = await makeView(sGeoDeny);
    await sleep(800);
    const denyRes = await geoOnce(v3.webContents, 15000);
    check('geo handler deny -> code 1, handler once',
      denyRes && denyRes.ok === false && denyRes.code === 1 && denyCalls === 1,
      JSON.stringify(denyRes) + ' calls=' + denyCalls);


    const sNotifAllow = session.fromPartition('temp:perm-live-notif');
    const notifInfos = [];
    sNotifAllow.setPermissionRequestHandler((info) => { notifInfos.push(info); return 'granted'; });
    const v4 = await makeView(sNotifAllow);
    await sleep(800);
    const notifAllow = await notifyOnce(v4.webContents, 15000);
    check('notifications handler allow -> granted',
      notifAllow === 'granted' && notifInfos.length >= 1 &&
      notifInfos[0].permission === 'desktop-notification' &&
      notifInfos[0].type === 'desktop-notification' &&
      notifInfos[0].origin === BASE && notifInfos[0].userContextId === sNotifAllow.userContextId,
      'state=' + notifAllow + ' info=' + JSON.stringify(notifInfos[0] || {}));

    const sNotifDeny = session.fromPartition('temp:perm-live-notifdeny');
    let notifDenyCalls = 0;
    sNotifDeny.setPermissionRequestHandler(() => { notifDenyCalls++; return false; });
    const v5 = await makeView(sNotifDeny);
    await sleep(800);
    const notifDeny = await notifyOnce(v5.webContents, 15000);


    check('notifications handler deny -> not granted, handler once',
      notifDeny !== 'granted' && notifDenyCalls === 1,
      'state=' + notifDeny + ' calls=' + notifDenyCalls);


    const sThrow = session.fromPartition('temp:perm-live-throw');
    sThrow.setPermissionRequestHandler(() => { throw new Error('boom'); });
    const v6 = await makeView(sThrow);
    await sleep(800);
    const throwRes = await geoOnce(v6.webContents, 15000);
    check('handler throwing denies (code 1)', throwRes && throwRes.ok === false && throwRes.code === 1,
      JSON.stringify(throwRes));


    const sTimeout = session.fromPartition('temp:perm-live-timeout');
    let timeoutCalls = 0;
    let lateResolve = null;
    sTimeout.setPermissionRequestHandler(() => {
      timeoutCalls++;
      if (timeoutCalls === 1) return new Promise((res) => { lateResolve = res; });
      return true;
    }, { timeoutMs: 400 });
    const v7 = await makeView(sTimeout);
    await sleep(800);
    const t0 = Date.now();
    const timeoutIdx = await geoStart(v7.webContents);
    const timeoutRes = await geoResult(v7.webContents, timeoutIdx, 15000);
    const elapsed = Date.now() - t0;
    check('handler timeout denies (code 1)',
      timeoutRes && timeoutRes.ok === false && timeoutRes.code === 1 && timeoutCalls === 1 && elapsed < 8000,
      JSON.stringify(timeoutRes) + ' calls=' + timeoutCalls + ' elapsed=' + elapsed);
    if (lateResolve) lateResolve(true);
    await sleep(600);
    const afterTimeout = await geoOnce(v7.webContents, 25000);
    check('session still works after timeout+late answer',
      afterTimeout && !(afterTimeout.ok === false && afterTimeout.code === 1) && timeoutCalls === 2,
      JSON.stringify(afterTimeout) + ' calls=' + timeoutCalls);


    const sConc = session.fromPartition('temp:perm-live-conc');
    let concCalls = 0;
    sConc.setPermissionRequestHandler(async () => { concCalls++; await sleep(300); return true; });
    const v8 = await makeView(sConc);
    await sleep(800);
    const concIdx1 = await geoStart(v8.webContents);
    const concIdx2 = await geoStart(v8.webContents);
    const conc = [await geoResult(v8.webContents, concIdx1, 25000), await geoResult(v8.webContents, concIdx2, 25000)];
    check('concurrent geo requests both allowed, handler twice',
      Array.isArray(conc) && conc.length === 2 &&
      conc.every((r) => !(r && r.ok === false && r.code === 1)) && concCalls === 2,
      JSON.stringify(conc) + ' calls=' + concCalls);


    const sDestroy = session.fromPartition('temp:perm-live-destroy');
    let destroyCalls = 0;
    let destroyResolve = null;
    sDestroy.setPermissionRequestHandler(() => {
      destroyCalls++;
      return new Promise((res) => { destroyResolve = res; });
    }, { timeoutMs: 8000 });
    const v9 = await makeView(sDestroy);
    await sleep(800);
    const destroyIdx = await geoStart(v9.webContents);
    for (let i = 0; i < 40 && destroyCalls === 0; i++) await sleep(100);
    check('handler reached before destroy', destroyCalls === 1, 'calls=' + destroyCalls);
    await v9.destroy();
    if (destroyResolve) destroyResolve(true);
    const afterDestroy = await geoResult(v9.webContents, destroyIdx, 3000);
    check('destroyed-view request settles without hanging',
      afterDestroy && afterDestroy.code !== -2, JSON.stringify(afterDestroy));

    const v9b = await makeView(sConc);
    const aliveRes = await geoOnce(v9b.webContents, 25000);
    check('integration alive after view destruction',
      aliveRes && !(aliveRes.ok === false && aliveRes.code === 1), JSON.stringify(aliveRes));





    const sMedia = session.fromPartition('temp:perm-live-media');
    const v10 = await makeView(sMedia);
    const mediaDevices = await execRetry(v10.webContents, `(function () {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        return Promise.resolve({ audio: -1, video: -1, enumerated: false });
      }
      return navigator.mediaDevices.enumerateDevices().then(function (list) {
        return {
          audio: list.filter(function (d) { return d.kind === 'audioinput'; }).length,
          video: list.filter(function (d) { return d.kind === 'videoinput'; }).length,
          enumerated: true
        };
      }, function (e) {
        return { audio: -1, video: -1, enumerated: false, error: String((e && e.message) || e) };
      });
    })()`);
    const mediaInfo = mediaDevices || { audio: -1, video: -1, enumerated: false };
    check('media device inventory readable',
      mediaInfo.enumerated === true && mediaInfo.audio >= 0 && mediaInfo.video >= 0,
      JSON.stringify(mediaInfo));
    console.log('[PERM] INFO media devices audio=' + mediaInfo.audio + ' video=' + mediaInfo.video +
      ' cameraBranch=' + (mediaInfo.video > 0 ? 'device-present' : 'no-device') +
      ' microphoneBranch=' + (mediaInfo.audio > 0 ? 'device-present' : 'no-device'));
    const camPresent = mediaInfo.video > 0;
    const cam = await mediaOnce(v10.webContents, 'cam', 15000);
    const camExpected = camPresent ? 'NotAllowedError' : 'NotFoundError';
    check('camera ' + (camPresent
        ? 'denied promptly (NotAllowedError, device present)'
        : 'rejected before permission (NotFoundError, no device, deny observer not invoked)'),
      cam && cam.ok === false && cam.name === camExpected,
      JSON.stringify(cam) + ' branch=' + (camPresent ? 'device-present' : 'no-device') +
      ' devices=' + mediaInfo.video);
    const micPresent = mediaInfo.audio > 0;
    const mic = await mediaOnce(v10.webContents, 'mic', 15000);
    const micExpected = micPresent ? 'NotAllowedError' : 'NotFoundError';
    check('microphone ' + (micPresent
        ? 'denied promptly (NotAllowedError, device present)'
        : 'rejected before permission (NotFoundError, no device, deny observer not invoked)'),
      mic && mic.ok === false && mic.name === micExpected,
      JSON.stringify(mic) + ' branch=' + (micPresent ? 'device-present' : 'no-device') +
      ' devices=' + mediaInfo.audio);
  }

  const passed = results.filter(Boolean).length;
  console.log('[PERM] SUMMARY ' + passed + '/' + results.length + ' PASS');
  console.log('[PERM] DONE mode=' + MODE);
  app.quit();
}).catch((e) => { console.error('[PERM] FATAL ' + e + '\n' + (e.stack || '')); try { app.quit(); } catch (_) {} });
