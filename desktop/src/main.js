"use strict";
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeImage, net, protocol, safeStorage, session, shell } = require("electron");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { Store, cleanEngine, cleanApi } = require("./store");
const { Engine, nvidiaInfo } = require("./engine");
const { Catalog } = require("./catalog");
const { ApiServer } = require("./apiserver");
const { Workspace } = require("./workspace");
const docs = require("./docs");
const { endpoint } = require("./endpoint");
const { Providers, authHeaders, toAnthropic, anthropicEvent, trimBase } = require("./providers");

const SMOKE = process.argv.includes("--smoke");
const ORIGIN = "milo://app";
const VERSION = require("../package.json").version;

protocol.registerSchemesAsPrivileged([{ scheme: "milo", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (process.platform === "linux" && (process.env.APPIMAGE || process.env.MILO_NO_SANDBOX)) {
  // Ubuntu 24.04 restringe los espacios de nombres de usuario y los AppImage no pueden usar chrome-sandbox.
  app.commandLine.appendSwitch("no-sandbox");
}
if (SMOKE) app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "milo-smoke-")));
app.setName("Milo");

const resources = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "bundle");
const uiDir = path.join(resources, "ui");

function val(p, name) {
  return p && p[name] != null ? String(p[name]) : "";
}

class Host {
  constructor() {
    this.home = app.getPath("userData");
    fs.mkdirSync(this.home, { recursive: true });
    this.win = null;
    this.captured = [];
    this.store = new Store(this.home);
    this.models = JSON.parse(fs.readFileSync(path.join(uiDir, "models.json"), "utf8"));
    this.catalog = new Catalog({ models: this.models, folder: path.join(this.home, "models"), send: (t, d) => this.send(t, d) });
    this.engine = new Engine({
      resources,
      home: this.home,
      store: this.store,
      log: (m) => this.log(m),
      notify: (m) => this.send("notice", m),
    });
    this.engine.custom = this.store.custom;
    this.workspace = new Workspace();
    this.providers = new Providers({
      home: this.home,
      canStore: () => !SMOKE && this.canStoreSecrets(),
      encrypt: (t) => safeStorage.encryptString(t),
      decrypt: (b) => safeStorage.decryptString(b),
    });
    this.api = new ApiServer({ engine: this.engine, ensureModel: (name) => this.ensureModel(name), log: (m) => this.log(m) });
    this.generation = null;
    this.photo = { data: "", id: "" };
    this.token = "";
    this.login = "";
    this.apiError = "";
    this.lastAlias = "";
    this.loading = Promise.resolve();
    this.gpus = [];
    this.loadAccount();
  }

  log(message) {
    const line = "[" + new Date().toISOString() + "] " + message;
    if (SMOKE) {
      try {
        fs.appendFileSync(process.env.MILO_SMOKE_LOG || path.join(os.tmpdir(), "milo-smoke.log"), line + "\n");
      } catch {}
      console.log(line);
    }
  }

  send(type, data) {
    this.captured.push({ type, data });
    if (this.captured.length > 5000) this.captured.splice(0, 2500);
    const win = this.win;
    if (win && !win.isDestroyed()) win.webContents.send("milo:event", JSON.stringify({ type, data }));
  }

  // ---- cuenta de GitHub: el token se guarda cifrado con el llavero del sistema ----
  get credentialFile() {
    return path.join(this.home, "account.bin");
  }
  canStoreSecrets() {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      return process.platform !== "linux" || safeStorage.getSelectedStorageBackend?.() !== "basic_text";
    } catch {
      return false;
    }
  }
  loadAccount() {
    if (SMOKE) return;
    try {
      const [login, token] = safeStorage.decryptString(fs.readFileSync(this.credentialFile)).split("\n");
      if (login && token) {
        this.login = login;
        this.token = token;
      }
    } catch {
      this.login = this.token = "";
    }
  }
  sendAccount() {
    this.send("account", { connected: this.token.length > 0, githubLogin: this.login });
  }
  async github(method, route, body) {
    if (!this.token) throw new Error("Conecta GitHub desde el perfil.");
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) throw new Error("Método no permitido.");
    if (!(route.startsWith("/search/code?") || route.startsWith("/repos/") || route === "/user" || route.startsWith("/user/repos")))
      throw new Error("Ruta de GitHub no permitida.");
    return this.githubWith(this.token, method, route, body);
  }
  async githubWith(token, method, route, body) {
    const res = await fetch("https://api.github.com" + route, {
      method,
      headers: {
        authorization: "Bearer " + token,
        accept: "application/vnd.github+json",
        "user-agent": "Milo-Desktop/" + VERSION,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(60000),
    });
    if (res.status === 404) throw new Error("GitHub no encontró la ruta. Comprueba la rama y los permisos.");
    if (!res.ok) {
      let detail = "";
      try {
        detail = String((await res.json()).message || "").slice(0, 200);
      } catch {}
      throw new Error("GitHub HTTP " + res.status + ". Revisa permisos y cambios en la rama." + (detail ? " " + detail : ""));
    }
    const raw = await res.text();
    return raw ? JSON.parse(raw) : {};
  }

  // ---- estado ----
  async sendCatalog() {
    if (!this.gpus.length) this.gpus = await nvidiaInfo();
    const vram = this.gpus.reduce((n, g) => Math.max(n, g.vramGb), 0);
    this.send("catalog", await this.catalog.state(vram));
  }
  engineState() {
    return {
      settings: this.store.engine,
      variants: this.engine.variants(),
      loaded: this.engine.list(),
      gpus: this.gpus,
      platform: process.platform,
      installing: this.engine.installing,
      api: { ...this.store.api, running: this.api.running, url: this.api.url(), error: this.apiError },
    };
  }
  sendProviders() {
    this.send("providers", { list: this.providers.list(), secure: this.canStoreSecrets() });
  }
  sendEngine() {
    this.send("engineState", this.engineState());
  }

  // ---- modelos ----
  async loadModel({ file, mmproj = null, modelId = null, alias = "" }) {
    const run = async () => {
      this.send("notice", "Cargando modelo…");
      const entry = await this.engine.start({ file, mmproj, modelId, alias });
      this.lastAlias = entry.alias;
      this.send("gguf", { url: entry.origin + "/v1", model: entry.alias, modelId, vision: !!mmproj });
      this.sendEngine();
      return entry;
    };
    const next = this.loading.then(run, run);
    this.loading = next.catch(() => {});
    return next;
  }
  async ensureModel(name) {
    const loaded = this.engine.byAlias(name);
    if (loaded) return loaded;
    const stem = (f) => path.basename(f.file).replace(/\.gguf$/i, "");
    const model = this.models.find((m) => m.id === name || stem(m.files[0]) === name);
    if (model && this.catalog.installed(model)) {
      const { file, mmproj } = this.catalog.paths(model.id);
      return this.loadModel({ file, mmproj, modelId: model.id, alias: stem(model.files[0]) });
    }
    const safe = path.basename(name);
    const direct = path.join(this.catalog.folder, safe + ".gguf");
    if (safe === name && fs.existsSync(direct)) return this.loadModel({ file: direct });
    return null;
  }

  // ---- chat con llama-server o con un servidor compatible ----
  async chat(p) {
    if (this.generation) throw new Error("Ya hay una respuesta en curso.");
    const control = new AbortController();
    const timeout = setTimeout(() => control.abort(), 30 * 60 * 1000);
    this.generation = control;
    let reason = "stop";
    let tps = 0;
    try {
      const config = p.server || {};
      const uri = endpoint(val(config, "url"), "/chat/completions");
      const local = this.engine.byOrigin(uri.origin);
      const base = trimBase(uri.href.slice(0, -"/chat/completions".length));
      const cloud = local ? null : this.providers.match(base);
      const anthropic = cloud?.provider.kind === "anthropic";
      if (val(p, "imageId")) {
        if (!(local || cloud) || this.photo.id !== val(p, "imageId") || !this.photo.data) throw new Error("Vuelve a adjuntar la foto.");
        const message = [...p.messages].reverse().find((m) => m && m.imageId === this.photo.id);
        message.content = [
          { type: "text", text: String(message.content ?? "") },
          { type: "image_url", image_url: { url: this.photo.data } },
        ];
      }
      const s = p.sampling;
      const creativity = val(p, "creativity");
      const body = {
        model: val(config, "model"),
        messages: p.messages.map((m) => ({ role: m.role, content: m.content })),
        stream: true,
        max_tokens: p.maxTokens > 0 ? p.maxTokens : undefined,
        temperature: s?.temp ?? (creativity === "precise" ? 0.2 : creativity === "creative" ? 1.0 : 0.7),
      };
      if (s) Object.assign(body, { top_p: s.topP, top_k: s.topK, min_p: s.minP, repeat_penalty: s.repeat });
      if (local) body.cache_prompt = true;
      const target = anthropic ? new URL(base + "/messages") : uri;
      if (anthropic) {
        // Anthropic rechaza combinar varios parámetros de muestreo: solo se envía la temperatura elegida.
        delete body.top_p, delete body.top_k, delete body.min_p, delete body.repeat_penalty;
        if (!s && !creativity) delete body.temperature;
      }
      const res = await fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json", ...(local ? { authorization: "Bearer " + local.key } : cloud ? authHeaders(cloud.provider, cloud.key) : {}) },
        body: JSON.stringify(anthropic ? toAnthropic(body) : body),
        signal: control.signal,
        redirect: "error",
      });
      if (!res.ok) {
        let detail = "";
        try {
          const j = await res.json();
          detail = String(j.error?.message || j.message || "").slice(0, 300).split(cloud?.key || "\u0000").join("***");
        } catch {}
        throw new Error("El servidor respondió " + res.status + (detail ? ": " + detail : "."));
      }
      let output = "", thinking = false, answering = false, last = 0;
      const delta = (d) => {
        if (!d) return;
        const thought = d.reasoning_content ?? d.reasoning;
        if (!answering && typeof thought === "string" && thought) {
          if (!thinking) output += "<think>";
          thinking = true;
          output += thought;
        }
        if (typeof d.content === "string" && d.content) {
          if (thinking) output += "</think>";
          thinking = false;
          answering = true;
          output += d.content;
        }
      };
      const type = res.headers.get("content-type") || "";
      if (type.includes("application/json")) {
        const choice = (await res.json()).choices?.[0] || {};
        delta(choice.message);
        reason = choice.finish_reason || "stop";
      } else {
        const decoder = new TextDecoder();
        let buffer = "";
        done: for await (const chunk of res.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let nl;
          while ((nl = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line.startsWith("data:")) continue;
            const part = line.slice(5).trim();
            if (part === "[DONE]") break done;
            let json;
            try {
              json = JSON.parse(part);
            } catch {
              continue;
            }
            if (anthropic) {
              const ev = anthropicEvent(json);
              if (ev.error) throw new Error(ev.error);
              delta({ content: ev.content, reasoning_content: ev.reasoning });
              if (ev.finish) reason = ev.finish;
              if (Date.now() - last > 55) {
                this.send("answer", output);
                last = Date.now();
              }
              continue;
            }
            if (json.timings?.predicted_per_second) tps = Math.round(json.timings.predicted_per_second * 10) / 10;
            const choice = json.choices?.[0];
            if (!choice) continue;
            delta(choice.delta);
            if (Date.now() - last > 55) {
              this.send("answer", output);
              last = Date.now();
            }
            if (choice.finish_reason) reason = choice.finish_reason;
          }
        }
      }
      if (!output) throw new Error("El servidor no devolvió texto.");
      this.send("answer", output);
    } catch (error) {
      if (!control.signal.aborted) throw error;
      reason = "cancelled";
    } finally {
      clearTimeout(timeout);
      this.generation = null;
    }
    this.send("metrics", { finishReason: reason, tps, stopped: reason === "cancelled" });
    this.send("done", true);
  }

  // ---- diálogos y archivos ----
  async pickPhoto(sessionId) {
    const r = await dialog.showOpenDialog(this.win, { filters: [{ name: "Fotos", extensions: ["png", "jpg", "jpeg", "bmp", "webp"] }], properties: ["openFile"] });
    if (r.canceled || !r.filePaths[0]) return;
    const file = r.filePaths[0];
    const image = nativeImage.createFromPath(file);
    if (image.isEmpty()) throw new Error("No se pudo leer la imagen.");
    const { width, height } = image.getSize();
    const preview = (max) => {
      const ratio = Math.min(1, max / Math.max(width, height));
      const scaled = ratio < 1 ? image.resize({ width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)), quality: "good" }) : image;
      return "data:image/jpeg;base64," + scaled.toJPEG(85).toString("base64");
    };
    this.photo = { data: preview(1280), id: require("node:crypto").randomBytes(8).toString("hex") };
    this.send("image", { status: "ready", sessionId, id: this.photo.id, name: path.basename(file), width, height, thumbnail: preview(160) });
  }

  async attach(p) {
    const r = await dialog.showOpenDialog(this.win, { properties: ["openFile", "multiSelections"] });
    if (r.canceled) return;
    const purpose = val(p, "purpose"), sessionId = val(p, "sessionId");
    for (const file of r.filePaths) {
      const name = path.basename(file), ext = path.extname(file).toLowerCase();
      try {
        if (purpose) {
          this.send("attachment", { name, text: await docs.readText(file), status: "ok", purpose, sessionId });
        } else if (ext === ".pdf") {
          const { text, truncated } = await docs.pdfText(file);
          this.send("attachment", { name, text, truncated, status: "ok", purpose, sessionId });
        } else if (docs.OFFICE.has(ext)) {
          this.send("attachment", { name, parts: docs.officeParts(file), status: "ok", purpose, sessionId });
        } else {
          this.send("attachment", { name, text: await docs.readText(file), status: "ok", purpose, sessionId });
        }
      } catch (error) {
        this.send("attachment", { name, status: "error", error: name + ": " + error.message, purpose, sessionId });
      }
    }
  }

  async pdfFromText(file, content) {
    const win = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
    try {
      await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(docs.documentHtml(content)));
      await fsp.writeFile(file, await win.webContents.printToPDF({ pageSize: "A4", margins: { marginType: "default" } }));
    } finally {
      win.destroy();
    }
  }

  async exportDocument(p) {
    const format = val(p, "format"), content = val(p, "content");
    let title = val(p, "title").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().replace(/^\.+|[. ]+$/g, "") || "Milo";
    if (format !== "raw") {
      if (!["xlsx", "pptx", "pdf", "docx", "md", "txt", "html"].includes(format)) throw new Error("Formato no admitido");
      title += "." + format;
    }
    const ext = path.extname(title).slice(1);
    const r = await dialog.showSaveDialog(this.win, { defaultPath: path.join(app.getPath("documents"), title), filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : [] });
    if (r.canceled || !r.filePath) return;
    await this.writeDocument(r.filePath, format, content);
    this.send("notice", "Guardado en " + r.filePath);
  }
  async writeDocument(file, format, content) {
    if (format === "xlsx" || format === "pptx") await fsp.writeFile(file, Buffer.from(content, "base64"));
    else if (format === "pdf") await this.pdfFromText(file, content);
    else if (format === "docx") await fsp.writeFile(file, docs.wordDocument(content));
    else if (format === "html") await fsp.writeFile(file, docs.documentHtml(content));
    else await fsp.writeFile(file, content, "utf8");
  }

  async pickFolder() {
    const r = await dialog.showOpenDialog(this.win, { title: "Compartir una carpeta con el asistente", properties: ["openDirectory"] });
    if (r.canceled || !r.filePaths[0]) return;
    this.workspace.open(r.filePaths[0]);
    this.send("folder", { name: this.workspace.name });
  }
  async folderAction(p) {
    const op = val(p, "op"), rel = val(p, "path");
    const result = await this.workspace.run(op, rel, p.content);
    const limit = 32000;
    this.send("fsresult", { id: val(p, "id"), op, path: rel, ok: true, result: result.slice(0, limit), truncated: result.length > limit });
  }

  // ---- dispatcher: mismo protocolo que el host de WebView2 ----
  async handle(op, p) {
    switch (op) {
      case "state":
        this.sendAccount();
        await this.sendCatalog();
        this.sendEngine();
        this.sendProviders();
        break;
      case "settingsLayout":
      case "studioOptions":
        break;
      case "image":
        await this.pickPhoto(val(p, "sessionId"));
        break;
      case "clearImage":
        this.photo = { data: "", id: "" };
        break;
      case "download":
        this.catalog.download(val(p, "id"), () => this.sendCatalog()).catch((e) => this.fail("download", e, p));
        break;
      case "cancel":
        this.catalog.cancel(val(p, "id"));
        break;
      case "delete":
        try {
          await this.catalog.remove(val(p, "id"));
        } finally {
          await this.sendCatalog();
          this.send("idle", true);
        }
        break;
      case "openCatalog": {
        const { file, mmproj } = this.catalog.paths(val(p, "id"));
        const stem = path.basename(file).replace(/\.gguf$/i, "");
        await this.loadModel({ file, mmproj, modelId: val(p, "id"), alias: stem });
        break;
      }
      case "pickGGUF": {
        const r = await dialog.showOpenDialog(this.win, { filters: [{ name: "Modelos GGUF", extensions: ["gguf"] }], properties: ["openFile"] });
        if (!r.canceled && r.filePaths[0]) await this.loadModel({ file: r.filePaths[0] });
        break;
      }
      case "serverModels": {
        const url = endpoint(val(p, "url"), "/models");
        const res = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: "error" });
        if (!res.ok) throw new Error("El servidor respondió " + res.status + ".");
        const models = ((await res.json()).data || []).map((m) => String(m.id));
        if (!models.length) throw new Error("No hay modelos activos.");
        this.send("serverModels", { url: url.href.slice(0, -7), models });
        break;
      }
      case "chat":
        await this.chat(p);
        break;
      case "stop":
        this.generation?.abort();
        break;
      case "connect": {
        const secret = val(p, "token").trim();
        const me = await this.githubWith(secret, "GET", "/user");
        const account = String(me.login);
        if (this.canStoreSecrets()) fs.writeFileSync(this.credentialFile, safeStorage.encryptString(account + "\n" + secret), { mode: 0o600 });
        else this.send("notice", "Este equipo no tiene llavero del sistema: GitHub quedará conectado solo hasta cerrar Milo.");
        this.token = secret;
        this.login = account;
        this.sendAccount();
        break;
      }
      case "disconnect":
        fs.rmSync(this.credentialFile, { force: true });
        this.token = this.login = "";
        this.sendAccount();
        break;
      case "api": {
        const result = await this.github(val(p, "method") || "GET", val(p, "path"), p.body);
        this.send("apiResult", { id: val(p, "id"), result });
        break;
      }
      case "openLink":
      case "tokenHelp": {
        const u = new URL(op === "tokenHelp" ? "https://github.com/settings/personal-access-tokens/new" : val(p, "url"));
        if (u.protocol === "https:" || u.protocol === "http:") await shell.openExternal(u.href);
        break;
      }
      case "draftEmail":
        await shell.openExternal("mailto:?body=" + encodeURIComponent(val(p, "text")));
        break;
      case "export":
        await this.exportDocument(p);
        break;
      case "attachFile":
        await this.attach(p);
        break;
      case "folderPick":
        await this.pickFolder();
        break;
      case "folderClear":
        this.workspace.close();
        this.send("folder", { name: "" });
        break;
      case "fs":
        await this.folderAction(p);
        break;
      // ---- proveedores en la nube ----
      case "providersGet":
        this.sendProviders();
        break;
      case "providerSave":
        this.providers.save(val(p, "id"), { key: val(p, "key"), base: val(p, "base"), kind: val(p, "kind") });
        if (!this.canStoreSecrets()) this.send("notice", "Este equipo no tiene llavero del sistema: la clave vale solo hasta cerrar Milo.");
        this.sendProviders();
        this.send("notice", "Proveedor guardado.");
        break;
      case "providerRemove":
        this.providers.remove(val(p, "id"));
        this.sendProviders();
        break;
      case "providerModels": {
        const id = val(p, "id");
        const provider = this.providers.preset(id);
        const key = this.providers.keys[id];
        if (!provider.base) throw new Error("Escribe la URL del servidor.");
        if (!key && id !== "custom") throw new Error("Guarda primero la clave de este proveedor.");
        const url = endpoint(provider.base, "/models");
        const res = await fetch(url, { headers: key ? authHeaders(provider, key) : {}, signal: AbortSignal.timeout(20000), redirect: "error" });
        if (res.status === 401 || res.status === 403) throw new Error("El proveedor rechazó la clave (" + res.status + ").");
        if (!res.ok) throw new Error("El proveedor respondió " + res.status + ".");
        const list = (await res.json()).data || [];
        const models = list.map((m) => String(m.id || m.name || "").replace(/^models\//, "")).filter(Boolean).sort();
        if (!models.length) throw new Error("El proveedor no devolvió modelos.");
        this.send("providerModels", { id, base: provider.base, models });
        break;
      }
      // ---- motor y API local ----
      case "engineGet":
        if (!this.gpus.length) this.gpus = await nvidiaInfo();
        this.sendEngine();
        break;
      case "engineSet":
        this.store.engine = cleanEngine(p.engine);
        this.store.save();
        this.sendEngine();
        this.send("notice", "Ajustes del motor guardados.");
        break;
      case "engineReload": {
        this.store.engine = cleanEngine(p.engine);
        this.store.save();
        const current = this.engine.byAlias(this.lastAlias);
        if (!current) {
          this.sendEngine();
          this.send("notice", "Ajustes guardados. Se aplicarán al cargar un modelo.");
          break;
        }
        await this.loadModel({ file: current.file, mmproj: current.mmproj, modelId: current.modelId, alias: current.alias });
        break;
      }
      case "engineUnload":
        this.engine.stop(val(p, "alias"));
        this.sendEngine();
        break;
      case "engineInstall": {
        const variant = val(p, "variant");
        if (!["cpu", "vulkan", "cuda"].includes(variant)) throw new Error("Variante desconocida.");
        this.sendEngine();
        this.send("notice", "Descargando el motor " + variant + "…");
        try {
          await this.engine.install(variant, (name, bytes, total) => this.send("engineProgress", { variant, name, bytes, total }));
        } finally {
          this.send("engineProgress", { variant, done: true });
          this.sendEngine();
        }
        this.send("notice", "Motor " + variant + " instalado y verificado.");
        break;
      }
      case "engineCustom": {
        const r = await dialog.showOpenDialog(this.win, { title: "Elegir llama-server", properties: ["openFile"] });
        if (r.canceled || !r.filePaths[0]) break;
        this.store.custom = this.engine.custom = r.filePaths[0];
        this.store.save();
        this.sendEngine();
        break;
      }
      case "apiConfig": {
        const config = cleanApi(p.api);
        this.store.api = config;
        this.store.save();
        this.apiError = "";
        try {
          if (config.on) await this.api.start(config);
          else await this.api.stop();
        } catch (error) {
          this.apiError = error.message;
          this.store.api = { ...config, on: false };
          this.store.save();
        }
        this.sendEngine();
        break;
      }
      default:
        break;
    }
  }

  fail(op, err, p) {
    const message = err && err.message ? err.message : String(err);
    this.log("Error en " + op + ": " + message);
    if (op === "chat") {
      this.send("operationError", { action: "chat", message });
      this.send("done", false);
    } else if (op === "serverModels") this.send("serverError", message);
    else if (op === "api") this.send("apiResult", { id: val(p, "id"), error: message });
    else if (op === "fs") this.send("fsresult", { id: val(p, "id"), ok: false, error: message });
    else if (op.startsWith("provider")) this.send("providerError", message);
    else if (op === "connect") this.send("githubError", { action: op, message });
    else this.send("error", message);
  }

  async shutdown() {
    this.generation?.abort();
    await this.api.stop().catch(() => {});
    this.engine.stopAll();
  }
}

let host = null;

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: "Milo",
    backgroundColor: "#1a1816",
    show: !SMOKE,
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  });
  host.win = win;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(ORIGIN + "/")) event.preventDefault();
  });
  win.loadURL(ORIGIN + "/index.html");
  return win;
}

function buildMenu() {
  const t = (label, click, accelerator) => ({ label, click, accelerator });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Milo",
        submenu: [
          t("Abrir modelo GGUF…", () => host.handle("pickGGUF", {}).catch((e) => host.fail("pickGGUF", e, {})), "CmdOrCtrl+O"),
          t("Compartir una carpeta…", () => host.handle("folderPick", {}).catch((e) => host.fail("folderPick", e, {})), "CmdOrCtrl+Shift+O"),
          t("Motor y API local", () => host.send("preferences", { panel: "engine" })),
          { type: "separator" },
          { role: "quit", label: "Salir" },
        ],
      },
      { label: "Edición", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
      { label: "Ver", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }, ...(app.isPackaged ? [] : [{ role: "toggleDevTools" }])] },
    ]),
  );
}

app.whenReady().then(async () => {
  if (!SMOKE && !app.requestSingleInstanceLock()) return app.quit();
  protocol.handle("milo", (request) => {
    const url = new URL(request.url);
    if (url.host !== "app") return new Response("No encontrado", { status: 404 });
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
    const file = path.resolve(uiDir, rel);
    if (file !== uiDir && !file.startsWith(uiDir + path.sep)) return new Response("Prohibido", { status: 403 });
    return net.fetch(pathToFileURL(file).href);
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  host = new Host();
  ipcMain.on("milo:command", (event, json) => {
    if (!event.senderFrame || !String(event.senderFrame.url).startsWith(ORIGIN + "/")) return;
    let message;
    try {
      message = JSON.parse(json);
    } catch {
      return;
    }
    const op = String(message.action || "");
    const data = message.data && typeof message.data === "object" ? message.data : {};
    host.handle(op, data).catch((error) => host.fail(op, error, data));
  });
  buildMenu();
  createWindow();
  if (host.store.api.on && !SMOKE) {
    host.api.start(host.store.api).catch((error) => {
      host.apiError = error.message;
    });
  }
  if (SMOKE) require("./smoke").run(host).then(
    (ok) => app.exit(ok ? 0 : 1),
    (error) => {
      host.log("SMOKE FALLÓ: " + (error && error.stack ? error.stack : error));
      app.exit(1);
    },
  );
});

app.on("second-instance", () => {
  const win = host && host.win;
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});
app.on("window-all-closed", () => app.quit());
let closing = false;
app.on("before-quit", (event) => {
  if (closing || !host) return;
  closing = true;
  event.preventDefault();
  host.shutdown().finally(() => app.exit(0));
});

