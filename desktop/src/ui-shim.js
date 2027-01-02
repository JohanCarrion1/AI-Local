"use strict";
// Se carga antes que desktop.js. Emula window.chrome.webview (WebView2) sobre el puente de Electron,
// de modo que la misma interfaz y el mismo protocolo de mensajes funcionan en Windows y Linux.
(() => {
  window.MiloElectron = true;
  const listeners = new Set();
  const webview = {
    postMessage: (message) => window.miloHost.post(JSON.stringify(message)),
    addEventListener: (type, callback) => {
      if (type === "message") listeners.add(callback);
    },
    removeEventListener: (type, callback) => {
      if (type === "message") listeners.delete(callback);
    },
  };
  if (!window.chrome) window.chrome = {};
  Object.defineProperty(window.chrome, "webview", { value: webview, configurable: true });
  window.miloHost.onMessage((json) => {
    let data;
    try {
      data = JSON.parse(json);
    } catch {
      return;
    }
    for (const callback of [...listeners]) callback({ data });
  });
})();
