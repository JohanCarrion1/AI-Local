"use strict";
// Puente mínimo: la interfaz solo puede enviar mensajes JSON y recibir eventos del host.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("miloHost", {
  post: (json) => ipcRenderer.send("milo:command", String(json)),
  onMessage: (callback) => {
    ipcRenderer.on("milo:event", (_event, json) => callback(json));
  },
});
