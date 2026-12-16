'use strict';

const { app, BrowserWindow, ipcMain } = require('newt');

const events = [];
ipcMain.handle('probe:event', (_event, data) => {
  events.push(data);
  console.log('[IPC-PROBE] event ' + JSON.stringify(data));
  return true;
});

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function check(name, ok, detail) {
  console.log('[IPC-PROBE] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 800, height: 600, title: 'IPC Probe', frame: true, preload: 'preload.js' });
  win.loadFile('src/index.html');
  await sleep(3000);

  await win.sendToRenderer('t:zero');
  await win.sendToRenderer('t:one', 'hola 🌸');
  await win.sendToRenderer('t:multi', 1, 'dos', { tres: 3 });
  await win.sendToRenderer('t:once', 'first');
  await sleep(600);
  await win.sendToRenderer('t:once', 'second');
  await win.sendToRenderer('t:removed', 'bad');
  await win.sendToRenderer('t:off', 'bad2');
  await sleep(1800);

  const by = (name) => events.filter((e) => e.name === name);
  const zero = by('zero')[0] || {};
  const one = by('one')[0] || {};
  const multi = by('multi')[0] || {};
  const once = by('once');
  check('on() zero args', zero.argc === 0 && zero.channel === 't:zero', JSON.stringify(zero));
  check('on() one arg', one.value === 'hola 🌸', JSON.stringify(one));
  check('on() multi args', JSON.stringify(multi.args) === JSON.stringify([1, 'dos', { tres: 3 }]), JSON.stringify(multi));
  check('once() fires exactly once', once.length === 1 && once[0].count === 1 && once[0].value === 'first', JSON.stringify(once));
  check('removeListener() prevents fire', by('removed-fired').length === 0, 'count=' + by('removed-fired').length);
  check('off() prevents fire', by('off-fired').length === 0, 'count=' + by('off-fired').length);
  console.log('[IPC-PROBE] DONE');
  app.quit();
}).catch((e) => console.error('[IPC-PROBE] FATAL ' + e + '\n' + (e.stack || '')));
