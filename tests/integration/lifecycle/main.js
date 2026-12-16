'use strict';

const { app, BrowserWindow, WebContentsView } = require('newt');

const MODE = process.env.QUIT_MODE || 'after-window';
let beforeQuitCount = 0;
app.on('before-quit', () => {
  beforeQuitCount++;
  console.log('[QUIT] before-quit #' + beforeQuitCount);
});
app.on('window-all-closed', () => {
  console.log('[QUIT] window-all-closed');
  if (MODE === 'close-button') app.quit();
});
app.on('closed', () => console.log('[QUIT] closed'));

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

app.whenReady().then(async () => {
  if (MODE === 'before-window') {
    console.log('[QUIT] mode=before-window, calling quit x3');
    app.quit();
    app.quit();
    app.quit();
    console.log('[QUIT] quit calls done, beforeQuitCount=' + beforeQuitCount);
    return;
  }

  const win = new BrowserWindow({ width: 800, height: 560, title: 'Quit Probe', frame: true });
  const view = new WebContentsView();
  view.setBounds({ x: 0, y: 0, width: 800, height: 560 });
  const attachP = win.contentView.addChildView(view).catch(() => {});
  win.loadFile('src/index.html');
  await attachP;
  await view.webContents.loadURL('http://127.0.0.1:' + (process.env.NAV_PORT || '18766') + '/normal.html').catch(() => {});
  await sleep(1500);
  console.log('[QUIT] window loaded url=' + view.webContents.getURL() + ' title=' + view.webContents.getTitle());

  if (MODE === 'after-window') {
    console.log('[QUIT] mode=after-window, calling quit x3');
    app.quit();
    app.quit();
    app.quit();
    console.log('[QUIT] quit calls done, beforeQuitCount=' + beforeQuitCount);
  } else if (MODE === 'close-button') {
    console.log('[QUIT] mode=close-button, waiting for UI close');
  }
}).catch((e) => console.error('[QUIT] FATAL ' + e + '\n' + (e.stack || '')));
