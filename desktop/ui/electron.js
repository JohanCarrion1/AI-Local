"use strict";
/* Panel «Motor y API local» de Milo Desktop (Electron). Se carga después de app.js. */
(() => {
  if (!window.MiloElectron) return;
  const $e = (id) => document.getElementById(id);
  let state = null;
  let installing = "";

  const numbers = { engGpu: "gpuLayers", engCtx: "context", engThreads: "threads", engBatch: "batch", engMoe: "moe", engSlots: "slots" };
  const checks = { engFlash: "flash", engMlock: "mlock", engMmap: "mmap", engMulti: "multi" };

  function editing() {
    const a = document.activeElement;
    return a && $e("engineGroup")?.contains(a) && /INPUT|SELECT/.test(a.tagName);
  }
  function collect() {
    const engine = { backend: $e("engBackend").value, kvType: $e("engKv").value, extra: $e("engExtra").value };
    for (const [id, key] of Object.entries(numbers)) engine[key] = Number($e(id).value);
    for (const [id, key] of Object.entries(checks)) engine[key] = $e(id).checked;
    return engine;
  }
  function collectApi() {
    return { on: $e("apiOn").checked, port: Number($e("apiPort").value), lan: $e("apiLan").checked, key: $e("apiKey").value.trim() };
  }
  function selectedVariant() {
    return state?.variants.find((v) => v.id === $e("engBackend").value);
  }
  function syncInstall() {
    const button = $e("engInstall");
    const v = selectedVariant();
    const auto = $e("engBackend").value === "auto";
    button.disabled = !!installing || auto || !v || (v.installed && v.id !== "custom") || (!v.downloadable && v.id !== "custom");
    button.textContent = v?.id === "custom" ? "Elegir llama-server…" : v?.installed ? "Variante instalada" : "Instalar la variante elegida";
  }
  function render() {
    if (!state || !$e("engineGroup")) return;
    const s = state.settings;
    if (!editing()) {
      const select = $e("engBackend");
      select.replaceChildren();
      const add = (value, text) => {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = text;
        select.append(o);
      };
      add("auto", "Automático (la mejor disponible)");
      for (const v of state.variants) add(v.id, v.label + (v.installed ? "" : v.downloadable ? " · sin instalar" : " · no disponible"));
      select.value = s.backend;
      for (const [id, key] of Object.entries(numbers)) $e(id).value = s[key];
      for (const [id, key] of Object.entries(checks)) $e(id).checked = !!s[key];
      $e("engKv").value = s.kvType;
      $e("engExtra").value = s.extra;
      $e("apiOn").checked = !!state.api.on && state.api.running;
      $e("apiPort").value = state.api.port;
      $e("apiLan").checked = !!state.api.lan;
      $e("apiKey").value = state.api.key;
    }
    const gpus = state.gpus.length ? state.gpus.map((g) => g.name + " · " + g.vramGb.toFixed(0) + " GB").join(", ") : "No se detectó una GPU NVIDIA; Vulkan sirve para AMD e Intel.";
    if (!installing) $e("engBackendInfo").textContent = gpus;
    syncInstall();
    const box = $e("engLoaded");
    box.replaceChildren();
    if (!state.loaded.length) box.textContent = "Ninguno.";
    for (const m of state.loaded) {
      const row = document.createElement("div");
      row.className = "row";
      const label = document.createElement("span");
      label.textContent = m.alias + " · " + m.backend + (m.vision ? " · visión" : "");
      const unload = document.createElement("button");
      unload.className = "quiet";
      unload.textContent = "Descargar de memoria";
      unload.onclick = () => command("engineUnload", { alias: m.alias });
      row.append(label, unload);
      box.append(row);
    }
    const status = $e("apiStatus");
    status.textContent = state.api.error ? state.api.error : state.api.running ? "Activo en " + state.api.url + (state.api.key ? " · con clave" : " · sin clave (solo este equipo)") : "Detenido.";
    status.className = state.api.error ? "error" : "";
  }

  function wire() {
    if (!$e("engineGroup") || wire.done) return;
    wire.done = true;
    $e("engBackend").addEventListener("change", syncInstall);
    $e("engInstall").onclick = () => {
      const v = selectedVariant();
      if (!v) return;
      if (v.id === "custom") return command("engineCustom");
      installing = v.id;
      $e("engBackendInfo").textContent = "Descargando " + v.id + "…";
      syncInstall();
      command("engineInstall", { variant: v.id });
    };
    $e("engSave").onclick = () => command("engineSet", { engine: collect() });
    $e("engReload").onclick = () => command("engineReload", { engine: collect() });
    $e("apiSave").onclick = () => command("apiConfig", { api: collectApi() });
    $e("apiCopy").onclick = async () => {
      const url = state?.api.url;
      if (!url) return toast("Activa el servidor primero.", true);
      try {
        await navigator.clipboard.writeText(url);
        toast("URL copiada: " + url);
      } catch {
        toast(url);
      }
    };
    command("engineGet");
  }


  /* ---------- proveedores de API en la nube ---------- */
  let providers = null, probed = null;
  const P = (id) => document.getElementById(id);
  function currentProvider() {
    return providers?.list.find((x) => x.id === P("provSelect").value);
  }
  function renderProviders() {
    if (!providers || !P("providersGroup")) return;
    const select = P("provSelect");
    if (!select.options.length) {
      for (const x of providers.list) select.append(new Option(x.label, x.id));
    }
    for (const o of select.options) {
      const x = providers.list.find((y) => y.id === o.value);
      o.textContent = x.label + (x.hasKey ? " ✓" : "");
    }
    const x = currentProvider();
    P("provCustom").classList.toggle("hidden", !x.custom);
    if (x.custom && document.activeElement !== P("provBase")) {
      P("provBase").value = x.base;
      P("provKind").value = x.kind;
    }
    P("provRemove").disabled = !x.hasKey;
    P("provKey").placeholder = x.hasKey ? "Clave guardada · pega otra para reemplazarla" : "Pega la clave; se guarda cifrada";
    if (!providers.secure)
      P("provStatus").textContent = "Este equipo no tiene llavero del sistema: las claves solo duran mientras Milo esté abierto.";
  }
  function wireProviders() {
    if (!P("providersGroup") || wireProviders.done) return;
    wireProviders.done = true;
    const status = (text, error = false) => {
      P("provStatus").textContent = text;
      P("provStatus").className = error ? "error" : "";
    };
    P("provSelect").onchange = () => {
      probed = null;
      P("provModel").replaceChildren();
      P("provUse").disabled = true;
      status("");
      renderProviders();
    };
    P("provSave").onclick = () => {
      const x = currentProvider();
      command("providerSave", { id: x.id, key: P("provKey").value, base: P("provBase").value, kind: P("provKind").value });
      P("provKey").value = "";
    };
    P("provRemove").onclick = () => {
      const x = currentProvider();
      confirmAction("Quitar la clave de " + x.label, "Se borra de este equipo.", () => command("providerRemove", { id: x.id }), "Quitar");
    };
    P("provProbe").onclick = () => {
      const x = currentProvider();
      status("Buscando modelos…");
      P("provProbe").disabled = true;
      command("providerModels", { id: x.id });
    };
    P("provUse").onclick = () => {
      if (running) return toast("Espera a que termine la respuesta.");
      if (!probed || !P("provModel").value) return;
      endpoint = { url: probed.base, model: P("provModel").value, provider: probed.id, vision: P("provVision").checked };
      localStorage.setItem("nexo.server", JSON.stringify(endpoint));
      serverLabel();
      updateHeader();
      renderChat();
      status("Activo · " + endpoint.model + " · " + currentProvider().label);
    };
    command("providersGet");
  }

  const previous = window.receive;
  window.receive = (type, data) => {
    if (type === "engineState") {
      state = data;
      if (!data.installing) installing = "";
      render();
      return;
    }
    if (type === "providers") {
      providers = data;
      renderProviders();
      return;
    }
    if (type === "providerModels" || type === "providerError") {
      if (!P("provProbe")) return;
      P("provProbe").disabled = false;
      if (type === "providerError") {
        P("provStatus").textContent = data;
        P("provStatus").className = "error";
        return;
      }
      probed = data;
      P("provModel").replaceChildren(...data.models.map((id) => new Option(id, id)));
      P("provUse").disabled = false;
      P("provStatus").className = "";
      P("provStatus").textContent = "Conexión correcta. Elige el modelo y pulsa Usar.";
      return;
    }
    if (type === "engineProgress") {
      if (data.done) {
        installing = "";
        syncInstall();
        return;
      }
      const pct = data.total ? Math.round((100 * data.bytes) / data.total) : 0;
      if ($e("engBackendInfo")) $e("engBackendInfo").textContent = "Descargando " + data.name + (pct ? " · " + pct + "%" : "");
      return;
    }
    return previous(type, data);
  };
  wire();
  wireProviders();
})();
