const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('igBridge', {
    notifyFollowClicked: (payload) => ipcRenderer.send('ig:follow-clicked', payload),
    log: (level, message) => ipcRenderer.send('ig:renderer-log', { level, message })
});