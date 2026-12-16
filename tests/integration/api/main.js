'use strict';

const newt = require('newt');
const { app, BrowserWindow, WebContentsView, WebContents, ipcMain, ipcRenderer } = newt;

const reports = [];
const results = [];
function check(name, ok, detail) {
  results.push(!!ok);
  console.log('[API] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

ipcMain.handle('probe:report', (_event, data) => { reports.push(data); return true; });
ipcMain.handle('probe:echo', (event, ...args) => ({
  senderIsWin: 'winRef' in global ? event.sender === global.winRef : false,
  channel: event.channel,
  hasReply: 'reply' in event,
  args: args
}));

let readyShown = false;
app.on('ready-to-show', () => { readyShown = true; });

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 640, title: 'API Probe', frame: true, preload: 'preload.js' });
  global.winRef = win;

  check('win.webContents undefined', win.webContents === undefined, String(win.webContents));
  check('win.sendToRenderer exists', typeof win.sendToRenderer === 'function', typeof win.sendToRenderer);

  let directErr = '';
  try { new WebContents(); } catch (e) { directErr = e.message; }
  check('new WebContents() throws', /cannot be constructed directly/.test(directErr), directErr);

  let secondErr = '';
  try { new BrowserWindow({ width: 400, height: 300 }); } catch (e) { secondErr = e.message; }
  check('second BrowserWindow throws', /Only one BrowserWindow/.test(secondErr), secondErr);

  check('removed APIs absent',
    typeof ipcMain.on === 'undefined' && typeof ipcMain.once === 'undefined' &&
    typeof ipcRenderer.send === 'undefined' && typeof ipcRenderer.sendSync === 'undefined',
    'ipcMain.on=' + typeof ipcMain.on + ' ipcMain.once=' + typeof ipcMain.once +
    ' ipcRenderer.send=' + typeof ipcRenderer.send + ' ipcRenderer.sendSync=' + typeof ipcRenderer.sendSync);

  const view = new WebContentsView();
  view.setBounds({ x: 0, y: 0, width: 900, height: 640 });
  const wcEvents = [];
  ['did-start-loading', 'did-finish-load', 'did-navigate', 'page-title-updated'].forEach((n) => {
    view.webContents.on(n, () => wcEvents.push(n));
  });
  const attachPromise = win.contentView.addChildView(view).catch(() => {});
  check('view.webContents exists', !!view.webContents && typeof view.webContents.loadURL === 'function' &&
    typeof view.webContents.send === 'undefined',
    'send=' + typeof view.webContents.send);

  win.loadFile('src/index.html');
  await attachPromise;
  await view.webContents.loadFile('src/local.html');
  await sleep(2500);

  const echoReport = reports.find((r) => r.kind === 'echo');
  const er = echoReport && echoReport.result ? echoReport.result : {};
  check('ipcMain.handle sender/args',
    er.senderIsWin === true && er.channel === 'probe:echo' && er.hasReply === false &&
    JSON.stringify(er.args) === JSON.stringify(['🌸á', ['x', 'y'], { n: 1 }]),
    JSON.stringify(er));

  check('loadFile + title events',
    /local\.html/.test(view.webContents.getURL()) &&
    view.webContents.getTitle() === 'Context Menu Test Page' &&
    wcEvents.indexOf('page-title-updated') !== -1,
    'url=' + view.webContents.getURL() + ' title=' + view.webContents.getTitle() + ' events=' + wcEvents.join(','));

  await win.sendToRenderer('t:hello', 'hola 🌸');
  await sleep(800);
  const hello = reports.find((r) => r.kind === 'hello');
  check('sendToRenderer + renderer event sender',
    !!hello && hello.sender === 'main' && hello.channel === 't:hello' && hello.value === 'hola 🌸',
    JSON.stringify(hello));

  check('app ready-to-show emitted', readyShown === true, 'readyShown=' + readyShown);

  await view.destroy();
  const stateAfter = view._state;
  await view.destroy();
  check('WebContentsView.destroy()', stateAfter === 'destroyed' && view._state === 'destroyed',
    'state=' + view._state);

  const passed = results.filter(Boolean).length;
  console.log('[API] SUMMARY ' + passed + '/' + results.length + ' PASS');
  console.log('[API] DONE');
  app.quit();
}).catch((e) => console.error('[API] FATAL ' + e + '\n' + (e.stack || '')));
