'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('jmApp', {
  getDefaults: () => ipcRenderer.invoke('app:defaults'),
  checkEnv: (options) => ipcRenderer.invoke('env:check', options || {}),
  chooseFolder: (current) => ipcRenderer.invoke('dialog:chooseFolder', current),
  openFolder: (folder) => ipcRenderer.invoke('shell:openFolder', folder),
  openRepo: () => ipcRenderer.invoke('shell:openRepo'),
  startDownload: (payload) => ipcRenderer.invoke('download:start', payload),
  stopDownload: () => ipcRenderer.invoke('download:stop'),
  onDownloadEvent: (callback) => subscribe('download:event', callback),
  onDownloadExit: (callback) => subscribe('download:exit', callback),
});
