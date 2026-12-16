'use strict';

const { contextBridge, ipcRenderer } = require('newt');

function report(entry) {
  ipcRenderer.invoke('probe:event', entry).catch(() => {});
}

ipcRenderer.on('t:zero', function (event, ...args) {
  report({ name: 'zero', argc: args.length, channel: event.channel, sender: event.sender });
});
ipcRenderer.on('t:one', (event, value) => {
  report({ name: 'one', value: value, channel: event.channel });
});
ipcRenderer.on('t:multi', (event, a, b, c) => {
  report({ name: 'multi', args: [a, b, c], channel: event.channel });
});

let onceCount = 0;
ipcRenderer.once('t:once', (event, value) => {
  onceCount++;
  report({ name: 'once', count: onceCount, value: value });
});

const removable = (event, value) => report({ name: 'removed-fired', value: value });
ipcRenderer.on('t:removed', removable);
ipcRenderer.removeListener('t:removed', removable);

const offable = (event, value) => report({ name: 'off-fired', value: value });
ipcRenderer.on('t:off', offable);
ipcRenderer.off('t:off', offable);

contextBridge.exposeInMainWorld('api', { ready: true });
