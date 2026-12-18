const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pshAgent", {
  getState: () => ipcRenderer.invoke("agent:get-state"),
  autoPair: (payload) => ipcRenderer.invoke("agent:auto-pair", payload),
  pair: (payload) => ipcRenderer.invoke("agent:pair", payload),
  unpair: () => ipcRenderer.invoke("agent:unpair"),
  refresh: () => ipcRenderer.invoke("agent:refresh"),
  openStudio: () => ipcRenderer.invoke("agent:open-studio"),
  installPlugin: () => ipcRenderer.invoke("agent:install-plugin"),
  addFolder: () => ipcRenderer.invoke("agent:add-folder"),
  openLogs: () => ipcRenderer.invoke("agent:open-logs"),
  onState: (cb) => ipcRenderer.on("agent:state", (_ev, snap) => cb(snap)),
});
