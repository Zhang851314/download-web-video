'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mdc', {
    getState: () => ipcRenderer.invoke('app:get-state'),
    addDownload: (payload) => ipcRenderer.invoke('tasks:add-download', payload),
    addCapture: (payload) => ipcRenderer.invoke('tasks:add-capture', payload),
    cancelTask: (id) => ipcRenderer.invoke('tasks:cancel', id),
    finishCaptureTask: (id) => ipcRenderer.invoke('tasks:finish-capture', id),
    removeTask: (id) => ipcRenderer.invoke('tasks:remove', id),
    clearFinished: () => ipcRenderer.invoke('tasks:clear-finished'),
    updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
    chooseDirectory: () => ipcRenderer.invoke('dialog:choose-directory'),
    openFile: (taskId) => ipcRenderer.invoke('shell:open-file', taskId),
    showTaskFile: (taskId) => ipcRenderer.invoke('shell:show-task-file', taskId),
    openDownloadDir: () => ipcRenderer.invoke('shell:open-download-dir'),
    openTaskRawDir: (taskId) => ipcRenderer.invoke('shell:open-task-raw-dir', taskId),
    getTaskLog: (taskId) => ipcRenderer.invoke('app:get-task-log', taskId),
    getLegal: () => ipcRenderer.invoke('legal:get'),
    acceptLegal: (payload) => ipcRenderer.invoke('legal:accept', payload),
    declineLegal: () => ipcRenderer.invoke('legal:decline'),
    openAutomation: () => ipcRenderer.invoke('automation:open-window'),
    openHelp: () => ipcRenderer.invoke('help:open-window'),
    onState: (callback) => {
        if (typeof callback !== 'function') return () => {};
        const listener = (_event, state) => {
            try { callback(state); } catch (err) { console.error(err); }
        };
        ipcRenderer.on('state:update', listener);
        return () => ipcRenderer.removeListener('state:update', listener);
    },
});
