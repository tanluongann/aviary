// The tenant door: hand a candidate bridge URL to the main process, or close the dialog.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aviaryConnect", {
  connect: (url) => ipcRenderer.invoke("aviary:connect", String(url ?? "")),
  cancel: () => ipcRenderer.send("aviary:cancel-connect"),
});
