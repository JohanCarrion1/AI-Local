"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

// Catálogo de modelos GGUF: descargas con SHA-256 y tamaño verificados, archivo temporal .part.
class Catalog {
  constructor({ models, folder, send }) {
    this.models = models;
    this.folder = folder;
    this.send = send;
    this.transfers = new Map();
    this.extraDirs = [];
  }
  filePath(entry) {
    return path.join(this.folder, path.basename(String(entry.file)));
  }
  find(id) {
    const model = this.models.find((m) => m.id === id);
    if (!model) throw new Error("Modelo desconocido.");
    return model;
  }
  installed(model) {
    return model.files.every((f) => {
      try {
        return fs.statSync(this.filePath(f)).size === f.size;
      } catch {
        return false;
      }
    });
  }
  installedIds() {
    return this.models.filter((m) => this.installed(m)).map((m) => m.id);
  }
  paths(id) {
    const model = this.find(id);
    if (!this.installed(model)) throw new Error("Vuelve a descargar el modelo.");
    return { file: this.filePath(model.files[0]), mmproj: model.files[1] ? this.filePath(model.files[1]) : null };
  }
  async state(vramGb = 0) {
    let storage = 0;
    try {
      await fsp.mkdir(this.folder, { recursive: true });
      const s = await fsp.statfs(this.folder);
      storage = (s.bavail * s.bsize) / 1073741824;
    } catch {}
    const ram = os.totalmem() / 1073741824;
    const available = os.freemem() / 1073741824;
    return { models: this.models, installed: this.installedIds(), ram, available, storage, budget: Math.max(0, available - 1) + vramGb, reserve: 1 };
  }
  cancel(id) {
    this.transfers.get(id)?.abort();
  }
  async remove(id) {
    const model = this.find(id);
    for (const f of model.files) await fsp.rm(this.filePath(f), { force: true });
  }
  async download(id, done) {
    const model = this.find(id);
    if (this.transfers.has(id)) return;
    const control = new AbortController();
    this.transfers.set(id, control);
    try {
      await fsp.mkdir(this.folder, { recursive: true });
      for (const entry of model.files) await this.weight(id, entry, control.signal);
      this.send("notice", "Modelo descargado y verificado.");
    } catch (error) {
      if (control.signal.aborted) this.send("notice", "Descarga cancelada.");
      else throw error;
    } finally {
      this.transfers.delete(id);
      this.send("download", { id, status: 16 });
      done?.();
    }
  }
  async weight(id, entry, signal) {
    const target = this.filePath(entry);
    const file = path.basename(target);
    const temp = target + "." + crypto.randomBytes(6).toString("hex") + ".part";
    const total = entry.size;
    let bytes = 0;
    const progress = (status) => this.send("download", { id, file, status, bytes, total });
    progress(1);
    try {
      const url = new URL(entry.url);
      if (url.protocol !== "https:") throw new Error("La descarga debe usar HTTPS.");
      const res = await fetch(url, { signal, headers: { "user-agent": "Milo-Desktop" } });
      if (!res.ok || !res.body) throw new Error("La descarga falló (" + res.status + ").");
      const hash = crypto.createHash("sha256");
      const out = fs.createWriteStream(temp, { flags: "wx" });
      let next = 0;
      try {
        for await (const chunk of res.body) {
          bytes += chunk.length;
          if (bytes > total) throw new Error("Tamaño inesperado del modelo.");
          hash.update(chunk);
          if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
          if (Date.now() >= next) {
            progress(2);
            next = Date.now() + 300;
          }
        }
        await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
      } catch (error) {
        out.destroy();
        throw error;
      }
      progress(8);
      if (bytes !== total || hash.digest("hex").toLowerCase() !== String(entry.sha256).toLowerCase())
        throw new Error("El modelo descargado no coincide con el catálogo.");
      await fsp.rename(temp, target);
    } finally {
      await fsp.rm(temp, { force: true });
    }
  }
}

module.exports = { Catalog };
