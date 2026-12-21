// The modal's only bridge: hand a one-time link to the main process, or close.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aviarySignIn", {
  submit: (url) => ipcRenderer.invoke("aviary:signin", String(url ?? "")),
  cancel: () => ipcRenderer.send("aviary:cancel-signin"),
});
