'use strict';

const { execFile } = require('node:child_process');
const { app, BrowserWindow, WebContentsView } = require('newt');

const XTEST_CLICK = process.env.XTEST_CLICK || '/tmp/opencode/xtest-click';
const XTEST_DRAG = process.env.XTEST_DRAG || '/tmp/opencode/xtest-drag';
function execTool(tool, args) {
  return new Promise((resolve) => {
    execFile(tool, args, (e, so, se) => resolve(String(so || se || '')));
  });
}
async function windowOrigin() {
  const out = await execTool(XTEST_CLICK, ['Window Events Probe', '400', '300', '1']);
  const m = out.match(/at=(\d+),(\d+)/);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : { x: 0, y: 0 };
}
async function drag(x1, y1, x2, y2) {
  return execTool(XTEST_DRAG, [String(x1), String(y1), String(x2), String(y2), '1']);
}

const BASE = 'http://127.0.0.1:' + (process.env.NAV_PORT || '18766');
const results = [];
function check(name, ok, detail) {
  results.push(!!ok);
  console.log('[WEV] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function loadAndWait(wc, url) {
  const done = new Promise((res) => { const t = setTimeout(res, 8000); wc.once('did-finish-load', () => { clearTimeout(t); res(); }); });
  await wc.loadURL(url).catch(() => {});
  await done; await sleep(400);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 640, title: 'Window Events Probe', frame: true });

  const resizeEvents = [];
  let focusCount = 0;
  let closedCount = 0;
  win.on('resize', (size) => resizeEvents.push(size));
  win.on('focus', () => { focusCount++; });
  win.on('closed', () => { closedCount++; console.log('[WEV] closed event #' + closedCount); });

  const initial = win.getSize();
  check('getSize initial', initial.width === 900 && initial.height === 640, JSON.stringify(initial));

  const view = new WebContentsView();
  view.setBounds({ x: 0, y: 0, width: 900, height: 320 });
  const fav1 = [];
  view.webContents.on('page-favicon-updated', (_e, favicons) => fav1.push(favicons.slice()));
  const attachP = win.contentView.addChildView(view).catch(() => {});
  win.loadFile('src/index.html');
  await attachP;
  await loadAndWait(view.webContents, BASE + '/favicon.html');
  await sleep(800);
  check('favicon A detected once',
    fav1.length === 1 && fav1[0].length > 0 &&
    (fav1[0].some((u) => /favicon\.ico/.test(u)) || fav1[0].some((u) => u.indexOf('data:image') === 0)),
    JSON.stringify(fav1));





  const beforeResize = resizeEvents.length;
  const sizeBefore = win.getSize();
  await execTool(XTEST_CLICK, ['Window Events Probe', '400', '10', '1']);
  await sleep(300);
  let sizeChanged = win.getSize();
  const dragAttempts = [
    (o, s) => [o.x + s.width + 2, o.y + Math.round(s.height / 2), o.x + s.width + 2 - 120, o.y + Math.round(s.height / 2)],
    (o, s) => [o.x + Math.round(s.width / 2), o.y + s.height + 2, o.x + Math.round(s.width / 2), o.y + s.height + 2 - 80],
    (o, s) => [o.x + s.width + 2, o.y + s.height + 2, o.x + s.width - 118, o.y + s.height - 78]
  ];
  for (const makeDrag of dragAttempts) {
    if (resizeEvents.length > beforeResize) break;
    const origin = await windowOrigin();
    const [x1, y1, x2, y2] = makeDrag(origin, win.getSize());
    await drag(x1, y1, x2, y2);
    await sleep(1200);
    sizeChanged = win.getSize();
  }
  if (resizeEvents.length === beforeResize) {
    await win.maximize();
    await sleep(1500);
    sizeChanged = win.getSize();
  }
  const lastResize = resizeEvents[resizeEvents.length - 1] || {};
  check('resize event fires with current size', resizeEvents.length > beforeResize &&
    (sizeChanged.width !== sizeBefore.width || sizeChanged.height !== sizeBefore.height) &&
    lastResize.width === sizeChanged.width && lastResize.height === sizeChanged.height,
    'before=' + JSON.stringify(sizeBefore) + ' after=' + JSON.stringify(sizeChanged) +
    ' events=' + JSON.stringify(resizeEvents.slice(beforeResize)));
  const dupResize = resizeEvents.some((s, i, arr) => i > 0 && s.width === arr[i - 1].width && s.height === arr[i - 1].height);
  check('no duplicate resize emissions', !dupResize, 'total=' + resizeEvents.length);






  const focusBefore = focusCount;
  await execTool(XTEST_CLICK, ['Window Events Probe', '400', '10', '1']);
  await sleep(600);
  await view.webContents.focus();
  await sleep(1200);
  const hasFocus = await view.webContents.executeJavaScript('document.hasFocus()');
  check('focus event after wc.focus', focusCount > focusBefore || hasFocus === true,
    'focusCount=' + focusCount + ' (was ' + focusBefore + ') hasFocus=' + hasFocus);


  const view2 = new WebContentsView();
  view2.setBounds({ x: 0, y: 320, width: 900, height: 320 });
  const fav2 = [];
  view2.webContents.on('page-favicon-updated', (_e, favicons) => fav2.push(favicons.slice()));
  await win.contentView.addChildView(view2).catch(() => {});
  await loadAndWait(view2.webContents, BASE + '/favicon2.html');
  await sleep(800);
  check('favicon B on second view only',
    fav2.length === 1 && fav1.length === 1 && fav2[0][0] !== fav1[0][0] &&
    (fav2[0].some((u) => /favicon2\.ico/.test(u)) || fav2[0].some((u) => u.indexOf('data:image') === 0)),
    'v1=' + JSON.stringify(fav1) + ' v2=' + JSON.stringify(fav2));

  await view.webContents.focus();
  await sleep(500);
  const focus1 = await view.webContents.executeJavaScript('document.hasFocus()');
  const focus2a = await view2.webContents.executeJavaScript('document.hasFocus()');
  check('wc.focus targets its own view', focus1 === true && focus2a === false,
    'v1=' + focus1 + ' v2=' + focus2a);
  await view2.webContents.focus();
  await sleep(500);
  const focus1b = await view.webContents.executeJavaScript('document.hasFocus()');
  const focus2b = await view2.webContents.executeJavaScript('document.hasFocus()');
  check('wc.focus switches views', focus1b === false && focus2b === true,
    'v1=' + focus1b + ' v2=' + focus2b);


  await loadAndWait(view.webContents, BASE + '/favicon2.html');
  await sleep(800);
  check('favicon update on navigation', fav1.length === 2 && fav1[1][0] !== fav1[0][0],
    JSON.stringify(fav1));
  await loadAndWait(view.webContents, BASE + '/bare/page.html');
  await sleep(1200);
  check('no favicon page emits nothing new', fav1.length === 2, 'v1=' + JSON.stringify(fav1));


  await view2.destroy();
  let focusErr = null;
  try { await view2.webContents.focus(); } catch (e) { focusErr = e; }
  check('focus on destroyed view rejects', !!focusErr, focusErr && focusErr.message);
  const stillAlive = await view.webContents.executeJavaScript('document.title');
  check('other view unaffected by destroy', stillAlive === 'Bare', String(stillAlive));


  let appClosed = 0;
  let appAllClosed = 0;
  let order = [];
  win.on('closed', () => order.push('bw-closed'));
  app.on('closed', () => { appClosed++; order.push('app-closed'); });
  app.on('window-all-closed', () => { appAllClosed++; order.push('window-all-closed'); app.quit(); });
  await win.close();
  for (let i = 0; i < 15 && order.indexOf('window-all-closed') === -1; i++) await sleep(100);
  check('closed fires once before app events',
    closedCount === 1 && order.indexOf('bw-closed') !== -1 &&
    order.indexOf('bw-closed') < order.indexOf('window-all-closed'),
    'closedCount=' + closedCount + ' order=' + order.join(','));

  const passed = results.filter(Boolean).length;
  console.log('[WEV] SUMMARY ' + passed + '/' + results.length + ' PASS');
  console.log('[WEV] DONE');
}).catch((e) => console.error('[WEV] FATAL ' + e + '\n' + (e.stack || '')));
