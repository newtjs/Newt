'use strict';

const fs = require('node:fs');
const { app, BrowserWindow, WebContentsView, downloads } = require('newt');

const BASE = 'http://127.0.0.1:' + (process.env.NAV_PORT || '18766');
const results = [];
function check(name, ok, detail) {
  results.push(!!ok);
  console.log('[DL] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function loadAndWait(wc, url) {



  for (let attempt = 0; attempt < 2; attempt++) {
    const done = new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('load timeout')), 45000); wc.once('did-finish-load', () => { clearTimeout(t); res(); }); });
    await wc.loadURL(url).catch(() => {});
    try { await done; await sleep(300); return; } catch (e) { if (attempt === 1) throw e; }
  }
}
function triggerDownload(wc, url) {
  return wc.executeJavaScript(
    '(() => { const a = document.createElement("a"); a.href = ' + JSON.stringify(url) +
    '; a.download = ""; document.body.appendChild(a); a.click(); a.remove(); return true; })()');
}

const events = [];
async function waitForAfter(idx, name, pred, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < (timeoutMs || 20000)) {
    const found = events.slice(idx).find((e) => e.name === name && pred(e.item));
    if (found) return found.item;
    await sleep(100);
  }
  throw new Error('timeout waiting ' + name);
}
function countFor(name, item) {
  return events.filter((e) => e.name === name && e.item === item).length;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 640, title: 'Downloads Probe', frame: true });
  const view = new WebContentsView();
  view.setBounds({ x: 0, y: 0, width: 900, height: 640 });
  const attachP = win.contentView.addChildView(view).catch(() => {});
  win.loadFile('src/index.html');
  await attachP;
  const wc = view.webContents;
  await loadAndWait(wc, BASE + '/storage.html');

  const cleanup = () => {
    for (const e of events) {
      try { if (e.item.path && fs.existsSync(e.item.path)) fs.unlinkSync(e.item.path); } catch (_) {}
    }
  };


  await triggerDownload(wc, BASE + '/download.txt');
  const dlDir = process.env.HOME + '/Downloads';
  let defaultOk = false;
  for (let i = 0; i < 150 && !defaultOk; i++) {
    await sleep(400);
    try { defaultOk = fs.readFileSync(dlDir + '/hello.txt', 'utf8') === 'hello downloads\n'; } catch (e) {}
  }
  check('download without observer uses default destination', defaultOk, dlDir + '/hello.txt');
  try { fs.unlinkSync(dlDir + '/hello.txt'); } catch (e) {}


  for (const name of ['started', 'progress', 'done', 'failed', 'cancelled']) {
    downloads.on(name, (item) => events.push({ name, item }));
  }
  await sleep(1200);


  let mark = events.length;
  await triggerDownload(wc, BASE + '/download.txt');
  const item1 = await waitForAfter(mark, 'started', (i) => /download\.txt/.test(i.url), 20000);
  const done1 = await waitForAfter(mark, 'done', (i) => i === item1, 20000);
  const fileBody = (() => { try { return fs.readFileSync(item1.path, 'utf8'); } catch (e) { return ''; } })();
  check('normal download url/path/filename',
    item1.filename === 'hello.txt' && done1.state === 'completed' &&
    done1.path.indexOf('Downloads') !== -1 && fileBody === 'hello downloads\n',
    'path=' + item1.path + ' state=' + done1.state);
  check('normal download bytes complete',
    done1.receivedBytes > 0 && done1.totalBytes === done1.receivedBytes && done1.percent === 100,
    'recv=' + done1.receivedBytes + ' total=' + done1.totalBytes + ' pct=' + done1.percent);
  check('started exactly once per download', countFor('started', item1) === 1, 'count=' + countFor('started', item1));


  mark = events.length;
  await triggerDownload(wc, BASE + '/download-slow.txt');
  const slow = await waitForAfter(mark, 'started', (i) => /download-slow/.test(i.url), 20000);
  const prog = await waitForAfter(mark, 'progress', (i) => i === slow && i.receivedBytes > 0, 20000);
  check('progress reports receivedBytes/percent',
    prog.receivedBytes > 0 && prog.receivedBytes < (prog.totalBytes || Infinity) &&
    prog.percent !== null && prog.percent >= 0 && prog.percent < 100,
    'recv=' + prog.receivedBytes + ' total=' + prog.totalBytes + ' pct=' + prog.percent);
  const cancelOk = await slow.cancel();
  const cancelled = await waitForAfter(mark, 'cancelled', (i) => i === slow, 20000);
  check('cancel() stops slow download', cancelOk === true && cancelled.state === 'cancelled',
    'cancelOk=' + cancelOk + ' state=' + cancelled.state);


  mark = events.length;
  await triggerDownload(wc, BASE + '/download-broken.txt');
  const broken = await waitForAfter(mark, 'started', (i) => /download-broken/.test(i.url), 20000);
  const failed = await waitForAfter(mark, 'failed', (i) => i === broken, 25000);
  check('broken download fails with state/error',
    failed.state === 'failed', 'state=' + failed.state + ' error=' + failed.error);


  const before = events.filter((e) => e.name === 'started').length;
  mark = events.length;
  await triggerDownload(wc, BASE + '/download-slow.txt');
  await triggerDownload(wc, BASE + '/download.txt');
  const s1 = await waitForAfter(mark, 'started', (i) => /download-slow/.test(i.url), 20000);
  const s2 = await waitForAfter(mark, 'started', (i) => /download\.txt/.test(i.url), 20000);
  await waitForAfter(mark, 'done', (i) => i === s2, 20000);
  if (s1.state === 'in_progress') {
    await s1.cancel();
    await waitForAfter(mark, 'cancelled', (i) => i === s1, 20000);
  }
  const simStarted = events.filter((e) => e.name === 'started').length;
  check('two simultaneous downloads distinct', s1 !== s2 && simStarted >= before + 2,
    'startedTotal=' + simStarted);
  check('no duplicate started per item',
    countFor('started', s1) === 1 && countFor('started', s2) === 1, '');

  cleanup();
  const leftovers = events.map((e) => e.item.path).filter((p) => p && fs.existsSync(p));
  check('downloaded files cleaned up', leftovers.length === 0, leftovers.join(','));

  const passed = results.filter(Boolean).length;
  console.log('[DL] SUMMARY ' + passed + '/' + results.length + ' PASS');
  console.log('[DL] DONE');
  app.quit();
}).catch((e) => { console.error('[DL] FATAL ' + e + '\n' + (e.stack || '')); try { app.quit(); } catch (_) {} });
