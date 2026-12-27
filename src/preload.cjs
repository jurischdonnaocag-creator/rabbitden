'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const allowed = new Set(['state:get','node:get','node:save','node:delete','node:select','node:test','subscription:import','subscription:refresh','subscription:delete','rule:save','rule:delete','rule:import','rule:export','profile:save','profile:delete','profile:select','profile:open','profile:reset','path:pick','claude:launch','connection:connect','connection:disconnect','settings:save','diagnostics:run','report:export','logs:clear','data:open','external:open']);
contextBridge.exposeInMainWorld('desktop', Object.freeze({
  invoke(action, payload) {
    if (!allowed.has(action)) return Promise.reject(new Error('不支持的操作'));
    return ipcRenderer.invoke('desktop:invoke', action, payload);
  },
  onEvent(callback) {
    if (typeof callback !== 'function') throw new TypeError('Expected callback');
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('desktop:event', listener);
    return () => ipcRenderer.removeListener('desktop:event', listener);
  }
}));
