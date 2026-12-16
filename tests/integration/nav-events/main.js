'use strict';

const { execFile } = require('node:child_process');
const { app, BrowserWindow, WebContentsView } = require('newt');

const BASE = 'http://127.0.0.1:' + (process.env.NAV_PORT || '18766');
const XTEST_CLICK = process.env.XTEST_CLICK || '/tmp/opencode/xtest-click';
const results = [];
function check(name, ok, detail) {
  results.push(!!ok);
  console.log('[NAVEV] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
let activeWc = null;
async function click(dx, dy) {


  if (activeWc) { try { await activeWc.focus(); } catch (e) {} }
  await sleep(250);
  return new Promise((resolve) => {
    execFile(XTEST_CLICK, ['Nav Events Probe', String(dx), String(dy), '1'], (e, so, se) => {
      console.log('[NAVEV] click ' + dx + ',' + dy + ' -> ' + String(so || se || (e && e.message)).trim());
      resolve();
    });
  });
}

function collect(wc, store) {
  ['did-start-loading', 'did-finish-load', 'did-stop-loading'].forEach((n) => {
    wc.on(n, () => store.push({ name: n }));
  });
  wc.on('did-fail-load', (_e, params) => store.push({ name: 'did-fail-load', params: params }));
  wc.on('did-navigate', (_e, url) => store.push({ name: 'did-navigate', url: url }));
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => store.push({ name: 'did-navigate-in-page', url: url, isMainFrame: isMainFrame }));
  wc.on('page-title-updated', (_e, title) => store.push({ name: 'page-title-updated', url: title }));
}
function count(store, name, from) { return store.slice(from).filter((e) => e.name === name).length; }
function seq(store, from) { return store.slice(from).map((e) => e.name.replace('did-', '')).join(','); }
async function waitCount(store, name, from, wanted, ms) {
  const end = Date.now() + (ms || 6000);
  while (Date.now() < end) {
    if (count(store, name, from) >= wanted) return true;
    await sleep(100);
  }
  return false;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 640, title: 'Nav Events Probe', frame: true });
  const view = new WebContentsView();
  view.setBounds({ x: 0, y: 0, width: 900, height: 640 });
  const events = [];
  collect(view.webContents, events);
  const attachP = win.contentView.addChildView(view).catch(() => {});
  win.loadFile('src/index.html');
  await attachP;
  await sleep(1200);
  const wc = view.webContents;
  activeWc = wc;


  check('about:blank inicial sin eventos de carga',
    count(events, 'did-start-loading', 0) === 0 && count(events, 'did-finish-load', 0) === 0 &&
    count(events, 'did-stop-loading', 0) === 0,
    'eventos=' + seq(events, 0));

  let m = events.length;
  await wc.loadURL(BASE + '/normal.html').catch(() => {});
  await sleep(2000);
  check('1 normal', count(events, 'did-start-loading', m) === 1 && count(events, 'did-navigate', m) === 1 &&
    count(events, 'did-finish-load', m) === 1 && count(events, 'did-stop-loading', m) === 1 &&
    count(events, 'did-fail-load', m) === 0, seq(events, m));

  m = events.length;
  await wc.loadURL(BASE + '/redirect.html').catch(() => {});
  await sleep(2000);
  check('2 redirect', count(events, 'did-start-loading', m) === 1 && count(events, 'did-navigate', m) === 1 &&
    count(events, 'did-finish-load', m) === 1 && count(events, 'did-stop-loading', m) === 1 &&
    count(events, 'did-fail-load', m) === 0 && /target\.html/.test(wc.getURL()),
    seq(events, m) + ' url=' + wc.getURL());

  m = events.length;
  await wc.loadURL(BASE + '/missing.html').catch(() => {});
  await sleep(2000);
  check('3 http404 es finish', count(events, 'did-finish-load', m) === 1 &&
    count(events, 'did-fail-load', m) === 0 && count(events, 'did-stop-loading', m) === 1, seq(events, m));

  m = events.length;
  await wc.loadURL('http://nonexistent.invalid/').catch(() => {});
  await sleep(3500);
  const dnsFail = events.slice(m).find((e) => e.name === 'did-fail-load');
  check('4 dns fail', count(events, 'did-start-loading', m) === 1 && count(events, 'did-fail-load', m) === 1 &&
    count(events, 'did-finish-load', m) === 0 && count(events, 'did-stop-loading', m) === 1 && count(events, 'did-navigate', m) === 0 &&
    !!dnsFail && typeof dnsFail.params.errorCode === 'number' && dnsFail.params.errorCode !== 0 &&
    /UNKNOWN_HOST/.test(dnsFail.params.errorDescription || '') &&
    /nonexistent\.invalid/.test(dnsFail.params.validatedURL || '') && dnsFail.params.isMainFrame === true,
    seq(events, m) + ' params=' + JSON.stringify(dnsFail && dnsFail.params));

  m = events.length;
  await wc.loadURL('http://127.0.0.1:9/nope').catch(() => {});
  await sleep(2000);
  const refFail = events.slice(m).find((e) => e.name === 'did-fail-load');
  check('5 connrefused (loc-only)', count(events, 'did-fail-load', m) === 1 &&
    count(events, 'did-finish-load', m) === 0 && count(events, 'did-start-loading', m) === 0 &&
    !!refFail && refFail.params.errorCode === null && refFail.params.errorDescription === null &&
    /127\.0\.0\.1:9\/nope/.test(refFail.params.validatedURL || ''),
    seq(events, m) + ' params=' + JSON.stringify(refFail && refFail.params));

  m = events.length;
  await wc.loadURL('http://127.0.0.1:9/nope').catch(() => {});
  await sleep(2000);
  check('5b reintento refused misma URL = segundo fail',
    count(events, 'did-fail-load', m) === 1, seq(events, m));

  m = events.length;
  await wc.loadURL('http://nonexistent.invalid/').catch(() => {});
  await sleep(3500);
  check('5c reintento DNS misma URL = segundo fail (sin duplicar por ciclo)',
    count(events, 'did-fail-load', m) === 1 && count(events, 'did-start-loading', m) === 1 &&
    count(events, 'did-stop-loading', m) === 1, seq(events, m));

  m = events.length;
  const slowP = wc.loadURL(BASE + '/slow.html').catch(() => {});
  await sleep(700);
  await wc.stop();
  await slowP;
  await sleep(1800);
  const abortFail = events.slice(m).find((e) => e.name === 'did-fail-load');
  check('6 stop() manual', count(events, 'did-start-loading', m) === 1 &&
    count(events, 'did-fail-load', m) === 1 && count(events, 'did-stop-loading', m) === 1 &&
    count(events, 'did-finish-load', m) === 0 &&
    !!abortFail && /ABORTED/.test(abortFail.params.errorDescription || abortFail.params.errorCode || ''),
    seq(events, m) + ' params=' + JSON.stringify(abortFail && abortFail.params));

  m = events.length;
  const supP = wc.loadURL(BASE + '/slow.html').catch(() => {});
  await sleep(600);
  await wc.loadURL(BASE + '/normal.html').catch(() => {});
  await supP;
  await sleep(2500);
  check('7 supersede', count(events, 'did-finish-load', m) === 1 &&
    count(events, 'did-start-loading', m) === 2 && count(events, 'did-stop-loading', m) === 2 &&
    count(events, 'did-fail-load', m) <= 1, seq(events, m));

  m = events.length;
  await wc.loadURL(BASE + '/subfail.html').catch(() => {});
  await sleep(2500);
  check('8 subrecurso no genera fail principal',
    count(events, 'did-finish-load', m) === 1 && count(events, 'did-fail-load', m) === 0, seq(events, m));

  m = events.length;
  await wc.loadURL(BASE + '/spa.html').catch(() => {});
  await sleep(1800);
  check('9 spa carga', count(events, 'did-finish-load', m) === 1, seq(events, m));

  m = events.length;
  await wc.loadURL(BASE + '/spa.html#frag1').catch(() => {});
  await sleep(1500);
  const hashEv = events.slice(m).find((e) => e.name === 'did-navigate-in-page');
  check('10 hash in-page', count(events, 'did-navigate-in-page', m) === 1 &&
    count(events, 'did-navigate', m) === 0 && count(events, 'did-start-loading', m) === 0 &&
    !!hashEv && /#frag1/.test(hashEv.url) && hashEv.isMainFrame === true && /#frag1/.test(wc.getURL()),
    seq(events, m) + ' url=' + (hashEv && hashEv.url));

  if (!/spa\.html/.test(wc.getURL())) {
    await loadAndWait(wc, BASE + '/spa.html');
    await sleep(500);
  }
  m = events.length;
  for (const dy of [95, 110, 80]) {
    await click(300, dy);




    const urlDeadline = Date.now() + 6000;
    while (Date.now() < urlDeadline && !/pushed=1/.test(wc.getURL())) await sleep(150);
    if (/pushed=1/.test(wc.getURL())) break;
  }
  await sleep(1200);
  check('11 pushState in-page', count(events, 'did-navigate-in-page', m) >= 1 &&
    count(events, 'did-navigate', m) === 0 && /pushed=1/.test(wc.getURL()),
    seq(events, m) + ' url=' + wc.getURL());

  m = events.length;
  for (const dy of [200, 215, 185]) {
    await click(300, dy);
    const urlDeadline = Date.now() + 6000;
    while (Date.now() < urlDeadline && !/replaced=1/.test(wc.getURL())) await sleep(150);
    if (/replaced=1/.test(wc.getURL())) break;
  }
  await sleep(1200);
  check('12 replaceState in-page', count(events, 'did-navigate-in-page', m) === 1 &&
    count(events, 'did-navigate', m) === 0 && /replaced=1/.test(wc.getURL()),
    seq(events, m) + ' url=' + wc.getURL());

  m = events.length;
  await wc.goBack().catch(() => {});
  await sleep(1500);
  check('13 spa back in-page', count(events, 'did-navigate-in-page', m) === 1 &&
    count(events, 'did-navigate', m) === 0, seq(events, m) + ' url=' + wc.getURL());

  m = events.length;
  await wc.goForward().catch(() => {});
  await sleep(1500);
  check('14 spa forward in-page', count(events, 'did-navigate-in-page', m) === 1 &&
    count(events, 'did-navigate', m) === 0, seq(events, m) + ' url=' + wc.getURL());





  m = events.length;
  await wc.executeJavaScript('history.pushState({}, "", "/spa.html#a"); history.pushState({}, "", "/spa.html#b"); true');
  await waitCount(events, 'did-navigate-in-page', m, 2);
  const fast = events.slice(m).filter((e) => e.name === 'did-navigate-in-page').map((e) => e.url);
  check('19 rapid #a -> #b emits both',
    fast.length === 2 && /#a$/.test(fast[0]) && /#b$/.test(fast[1]),
    seq(events, m) + ' urls=' + JSON.stringify(fast));

  m = events.length;
  await wc.executeJavaScript('history.pushState({}, "", "/spa.html?replaced=1"); history.pushState({}, "", "/spa.html?replaced=1#anchor1"); true');
  await waitCount(events, 'did-navigate-in-page', m, 2);
  const frag = events.slice(m).filter((e) => e.name === 'did-navigate-in-page').map((e) => e.url);
  check('20 identical base with added fragment emits both',
    frag.length === 2 && /replaced=1$/.test(frag[0]) && /replaced=1#anchor1$/.test(frag[1]),
    seq(events, m) + ' urls=' + JSON.stringify(frag));

  m = events.length;
  await wc.executeJavaScript('history.pushState({}, "", "/spa.html?same=1"); history.pushState({}, "", "/spa.html?same=1"); true');
  await waitCount(events, 'did-navigate-in-page', m, 2);
  const same = events.slice(m).filter((e) => e.name === 'did-navigate-in-page').map((e) => e.url);
  check('21 identical URL twice emits both',
    same.length === 2 && same.every((u) => /\?same=1$/.test(u)),
    seq(events, m) + ' urls=' + JSON.stringify(same));

  m = events.length;
  await wc.goBack().catch(() => {});
  await waitCount(events, 'did-navigate-in-page', m, 1);
  await wc.goForward().catch(() => {});
  await waitCount(events, 'did-navigate-in-page', m, 2);
  check('22 traversal between identical-URL entries emits both',
    count(events, 'did-navigate-in-page', m) === 2 && count(events, 'did-navigate', m) === 0 &&
    events.slice(m).filter((e) => e.name === 'did-navigate-in-page').every((e) => /\?same=1$/.test(e.url)),
    seq(events, m) + ' url=' + wc.getURL());

  m = events.length;
  await wc.loadURL(BASE + '/normal.html').catch(() => {});
  await sleep(1800);
  await wc.reload().catch(() => {});
  await sleep(2000);
  check('15 reload', count(events, 'did-start-loading', m) === 2 &&
    count(events, 'did-finish-load', m) === 2 && count(events, 'did-stop-loading', m) === 2 &&
    count(events, 'did-fail-load', m) === 0, seq(events, m));

  m = events.length;
  await wc.loadURL(BASE + '/iframe.html').catch(() => {});
  await sleep(2800);
  check('16 iframe gated top', count(events, 'did-finish-load', m) === 1 &&
    count(events, 'did-navigate', m) === 1 && count(events, 'did-fail-load', m) === 0 &&
    count(events, 'did-start-loading', m) === 1, seq(events, m));


  const events2 = [];
  const view2 = new WebContentsView();
  view2.setBounds({ x: 0, y: 320, width: 450, height: 320 });
  collect(view2.webContents, events2);
  await win.contentView.addChildView(view2).catch(() => {});
  await sleep(1200);
  const blankClean = events2.filter((e) => e.name.indexOf('loading') !== -1 || e.name === 'did-fail-load').length === 0;
  const before2 = events.length;
  await view2.webContents.loadURL(BASE + '/target.html').catch(() => {});
  await sleep(2200);
  check('17-18 dos vistas independientes',
    blankClean && count(events2, 'did-finish-load', 0) === 1 && count(events2, 'did-stop-loading', 0) === 1 &&
    count(events, 'did-finish-load', before2) === 0 && /target\.html/.test(view2.webContents.getURL()),
    'v2=' + seq(events2, 0) + ' v1durante=' + seq(events, before2));

  const passed = results.filter(Boolean).length;
  console.log('[NAVEV] SUMMARY ' + passed + '/' + results.length + ' PASS');
  console.log('[NAVEV] DONE');
  app.quit();
}).catch((e) => console.error('[NAVEV] FATAL ' + e + '\n' + (e.stack || '')));
