'use strict';

const { contextBridge, ipcRenderer } = require('newt');

ipcRenderer.on('t:hello', (event, value) => {
  ipcRenderer.invoke('probe:report', {
    kind: 'hello', sender: event.sender, channel: event.channel, value: value
  }).catch(() => {});
});

contextBridge.exposeInMainWorld('api', {
  echo: (...args) => ipcRenderer.invoke('probe:echo', ...args),
  report: (data) => ipcRenderer.invoke('probe:report', data)
});
