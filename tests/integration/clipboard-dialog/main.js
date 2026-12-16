'use strict';

const fs = require('node:fs');
const ZFILE = process.env.ZENITY_ARGS_FILE || '/tmp/etapa2/zenity-args.txt';
const { app, BrowserWindow, clipboard, dialog } = require('newt');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 640, height: 420, title: 'Etapa2 Probe', frame: true });
  win.loadFile('src/index.html');
  await sleep(1800);

  const w = clipboard.writeText('hola 🌸 clipboard');
  const r = clipboard.readText();
  console.log('[E2] clipboard write=' + w + ' read=' + JSON.stringify(r) +
    ' roundtrip=' + (r === 'hola 🌸 clipboard'));

  const od = await dialog.showOpenDialog({
    title: 'Abrir 🌸',
    defaultPath: '/tmp/orig',
    filters: [{ name: 'Texto', extensions: ['txt', 'md'] }],
    properties: ['multiSelections']
  });
  console.log('[E2] openDialog=' + JSON.stringify(od));
  console.log('[E2] zenityArgsOpen=' + JSON.stringify(fs.readFileSync(ZFILE, 'utf8')));

  const sd = await dialog.showSaveDialog({ title: 'Guardar', defaultPath: '/tmp/out.txt' });
  console.log('[E2] saveDialog=' + JSON.stringify(sd));
  console.log('[E2] zenityArgsSave=' + JSON.stringify(fs.readFileSync(ZFILE, 'utf8')));

  console.log('[E2] DONE');
  app.quit();
}).catch((e) => console.error('[E2] FATAL ' + e + '\n' + (e.stack || '')));
