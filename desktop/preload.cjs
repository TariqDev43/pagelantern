const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('readerApp', {
  config: () => ipcRenderer.invoke('reader:config'),
  checkForUpdates: () => ipcRenderer.invoke('reader:update'),
  download: () => ipcRenderer.invoke('reader:download'),
  onProgress: (cb) => { const f = (_e, p) => cb(Number(p) || 0); ipcRenderer.on('reader:progress', f); return () => ipcRenderer.removeListener('reader:progress', f); },
  gutenberg: (path) => ipcRenderer.invoke('reader:gutenberg', String(path)),
  lib: (key, path) => ipcRenderer.invoke('reader:lib', String(key), String(path)),
  dictionary: (word) => ipcRenderer.invoke('reader:dictionary', String(word)),
  cloud: (req) => ipcRenderer.invoke('reader:cloud', req),
  cloudToken: (op, val) => ipcRenderer.invoke('reader:cloudtoken', op, val),
  restart: () => ipcRenderer.invoke('reader:restart'),
  onOpenFile: (cb) => { ipcRenderer.on('reader:open', (_e, f) => cb(f)); ipcRenderer.send('reader:ready'); },
});
