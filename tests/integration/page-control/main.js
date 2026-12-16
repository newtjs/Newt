'use strict';

const { app, BrowserWindow, WebContentsView } = require('newt');

const BASE = 'http://127.0.0.1:' + (process.env.NAV_PORT || '18766');
const results = [];
function check(name, ok, detail) {
  results.push(!!ok);
  console.log('[PAGE] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function loadAndWait(wc2, url) {
  const done = new Promise((resolve) => {
    const timer = setTimeout(resolve, 8000);
    wc2.once('did-finish-load', () => { clearTimeout(timer); resolve(); });
  });
  await wc2.loadURL(url).catch(() => {});
  await done;
  await sleep(400);
}
async function rejects(fn) {
  try { await fn(); return null; } catch (e) { return e; }
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 640, title: 'Page Control Probe', frame: true });
  const view = new WebContentsView();
  view.setBounds({ x: 0, y: 0, width: 900, height: 640 });
  const attachP = win.contentView.addChildView(view).catch(() => {});
  win.loadFile('src/index.html');
  await attachP;
  const wc = view.webContents;
  await loadAndWait(wc, BASE + '/control.html');

  check('executeJS number', (await wc.executeJavaScript('1 + 2')) === 3, '');
  check('executeJS string unicode', (await wc.executeJavaScript('"hola 🌸"')) === 'hola 🌸', '');
  check('executeJS boolean', (await wc.executeJavaScript('document.title === "Control Page"')) === true, '');
  const obj = await wc.executeJavaScript('({ a: [1, "á"], b: true })');
  check('executeJS object', JSON.stringify(obj) === JSON.stringify({ a: [1, 'á'], b: true }), JSON.stringify(obj));
  check('executeJS promise', (await wc.executeJavaScript('new Promise((r) => setTimeout(() => r("async 🌸"), 60))')) === 'async 🌸', '');
  check('executeJS undefined -> null', (await wc.executeJavaScript('undefined')) === null, '');
  const err = await rejects(() => wc.executeJavaScript('throw new Error("boom 🌸")'));
  check('executeJS error propagates', !!err && /boom 🌸/.test(err.message), err && err.message);
  const synErr = await rejects(() => wc.executeJavaScript('const = 1'));
  check('executeJS syntax error rejects', !!synErr, synErr && synErr.message);
  check('no privileges leaked',
    (await wc.executeJavaScript('typeof require')) === 'undefined' &&
    (await wc.executeJavaScript('typeof process')) === 'undefined' &&
    (await wc.executeJavaScript('typeof Components')) === 'undefined', '');


  const navP = wc.executeJavaScript('new Promise(() => {})').then(
    () => 'resolved', (e) => 'rejected:' + e.message);
  await sleep(300);
  await wc.loadURL(BASE + '/normal.html').catch(() => {});
  const navOutcome = await navP;
  check('executeJS navigation rejects pending', /^rejected:/.test(navOutcome), navOutcome);
  await loadAndWait(wc, BASE + '/control.html');


  check('zoom initial 1', wc.getZoomFactor() === 1, String(wc.getZoomFactor()));
  await wc.setZoomFactor(1.5);
  const zoomNow = await wc.executeJavaScript('parseFloat(getComputedStyle(document.documentElement).zoom) || 1');
  check('zoom applied', wc.getZoomFactor() === 1.5 && zoomNow === 1.5, 'cached=' + wc.getZoomFactor() + ' page=' + zoomNow);
  await loadAndWait(wc, BASE + '/normal.html');
  const zoomAfterNav = await wc.executeJavaScript('parseFloat(getComputedStyle(document.documentElement).zoom) || 1');
  check('zoom persists across navigation', zoomAfterNav === 1.5, 'page=' + zoomAfterNav);
  check('zoom invalid rejected',
    !!(await rejects(() => wc.setZoomFactor(0))) &&
    !!(await rejects(() => wc.setZoomFactor(-1))) &&
    !!(await rejects(() => wc.setZoomFactor(NaN))) &&
    !!(await rejects(() => wc.setZoomFactor('x'))), '');

  const view2 = new WebContentsView();
  view2.setBounds({ x: 0, y: 320, width: 450, height: 320 });
  await win.contentView.addChildView(view2).catch(() => {});
  await loadAndWait(view2.webContents, BASE + '/control.html');
  const zoom2 = await view2.webContents.executeJavaScript('parseFloat(getComputedStyle(document.documentElement).zoom) || 1');
  check('zoom independent per view', view2.webContents.getZoomFactor() === 1 && zoom2 === 1,
    'v2cached=' + view2.webContents.getZoomFactor() + ' v2page=' + zoom2);


  await loadAndWait(wc, BASE + '/control.html');
  const key1 = await wc.insertCSS('#heading { color: rgb(255, 0, 0); }');
  const redNow = await wc.executeJavaScript('getComputedStyle(document.getElementById("heading")).color');
  check('insertCSS applies + returns key', typeof key1 === 'string' && key1.length > 0 && /255, 0, 0/.test(redNow),
    'key=' + key1 + ' color=' + redNow);
  const key2 = await wc.insertCSS('#heading { font-weight: bold; }');
  const boldNow = await wc.executeJavaScript('getComputedStyle(document.getElementById("heading")).fontWeight');
  check('insertCSS multiple accumulate', key2 !== key1 && (boldNow === 'bold' || boldNow === '700'), 'weight=' + boldNow);
  check('removeCSS removes exactly one', (await wc.removeCSS(key1)) === true &&
    (await wc.removeCSS(key1)) === false, '');
  const afterRemove = await wc.executeJavaScript('getComputedStyle(document.getElementById("heading")).color');
  check('removeCSS effect gone', !/255, 0, 0/.test(afterRemove), afterRemove);
  const v2Color = await view2.webContents.executeJavaScript('getComputedStyle(document.getElementById("heading")).color');
  check('CSS independent per view', !/255, 0, 0/.test(v2Color || ''), String(v2Color));
  await loadAndWait(wc, BASE + '/normal.html');
  await loadAndWait(wc, BASE + '/control.html');
  const afterNavColor = await wc.executeJavaScript('getComputedStyle(document.getElementById("heading")).color');
  check('CSS dropped on navigation', !/255, 0, 0/.test(afterNavColor), afterNavColor);


  const f1 = await wc.findInPage('dolor');
  check('find found (insensitive default)', f1 && f1.found === true, JSON.stringify(f1));
  const f2 = await wc.findInPage('beta');
  check('find insensitive matches BETA', f2.found === true, JSON.stringify(f2));
  const f3 = await wc.findInPage('beta', { caseSensitive: true });
  check('find case-sensitive miss', f3.found === false, JSON.stringify(f3));
  const f4 = await wc.findInPage('BETA', { caseSensitive: true });
  check('find case-sensitive hit', f4.found === true, JSON.stringify(f4));
  const f5 = await wc.findInPage('zzzz-no-existe');
  check('find not found', f5.found === false, JSON.stringify(f5));
  const f6 = await wc.findInPage('Alpha', { forward: false });
  check('find backwards', f6.found === true, JSON.stringify(f6));
  const stopped = await wc.stopFindInPage();
  const sel = await wc.executeJavaScript('String(window.getSelection())');
  check('stopFindInPage clears selection', stopped === true && sel === '', 'sel=' + JSON.stringify(sel));


  const pendingP = view2.webContents.executeJavaScript('new Promise(() => {})').then(
    () => 'resolved', (e) => 'rejected:' + e.message);
  await sleep(300);
  await view2.destroy();
  const destroyOutcome = await pendingP;
  check('destroy rejects pending execution', /^rejected:/.test(destroyOutcome), destroyOutcome);

  const passed = results.filter(Boolean).length;
  console.log('[PAGE] SUMMARY ' + passed + '/' + results.length + ' PASS');
  console.log('[PAGE] DONE');
  app.quit();
}).catch((e) => console.error('[PAGE] FATAL ' + e + '\n' + (e.stack || '')));
