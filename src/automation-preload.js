'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mdcAutomation', {
    getCatalog: () => ipcRenderer.invoke('automation:get-catalog'),
    run: (payload) => ipcRenderer.invoke('automation:run', payload),
    openOutput: () => ipcRenderer.invoke('automation:open-output'),
    openPath: (target) => ipcRenderer.invoke('automation:open-path', target),
});
