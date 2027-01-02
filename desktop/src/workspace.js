"use strict";
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { anyText, readText } = require("./docs");

const HIDDEN = new Set([".git", "node_modules", ".gradle", "bin", "obj", ".vs", "dist", "build", "__pycache__", ".venv", "target"]);
const MAX_HITS = 250;

// Carpeta de trabajo que el usuario comparte con el asistente. Todo acceso se resuelve dentro de ella.
class Workspace {
  constructor() {
    this.root = "";
  }
  open(dir) {
    this.root = fs.realpathSync(dir);
  }
  close() {
    this.root = "";
  }
  get name() {
    return this.root ? path.basename(this.root) : "";
  }
  resolve(rel) {
    if (!this.root) throw new Error("Selecciona una carpeta desde el chat.");
    let target = this.root;
    for (const part of String(rel || "").replace(/\\/g, "/").split("/")) {
      if (part === "." || part === "") continue;
      if (part === ".." || part.includes(":") || part.endsWith(".") || part.endsWith(" ") || part.toLowerCase() === ".git") throw new Error("Ruta no válida.");
      target = path.join(target, part);
      let info = null;
      try {
        info = fs.lstatSync(target);
      } catch {}
      if (info?.isSymbolicLink()) throw new Error("Enlace no permitido.");
    }
    return target;
  }
  visible(name) {
    return !HIDDEN.has(name.toLowerCase());
  }

  async run(op, rel, content) {
    const target = this.resolve(rel);
    switch (op) {
      case "list": {
        const items = (await fsp.readdir(target, { withFileTypes: true })).filter((e) => this.visible(e.name) && !e.isSymbolicLink());
        items.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
        return items.slice(0, 300).map((e) => e.name + (e.isDirectory() ? "/" : "")).join("\n");
      }
      case "read":
        return (await anyText(target, 64000)).text;
      case "mkdir":
        await fsp.mkdir(target, { recursive: true });
        return "Carpeta creada";
      case "write":
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.writeFile(target, String(content ?? ""), "utf8");
        return "Guardado";
      case "search":
        return this.search(String(rel || "").trim());
      default:
        throw new Error("Operación no admitida.");
    }
  }

  async search(word) {
    if (word.length < 2) throw new Error("Escribe al menos 2 caracteres para buscar.");
    const needle = word.toLowerCase();
    const hits = [];
    const stack = [this.root];
    const deadline = Date.now() + 15000;
    let scanned = 0;
    while (stack.length && hits.length < MAX_HITS && Date.now() < deadline) {
      const dir = stack.pop();
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (!this.visible(e.name) || e.isSymbolicLink()) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          stack.push(full);
          continue;
        }
        let text;
        try {
          if ((await fsp.stat(full)).size > 1_000_000) continue;
          text = await readText(full);
        } catch {
          continue;
        }
        scanned++;
        const lines = text.split("\n");
        for (let i = 0; i < lines.length && hits.length < MAX_HITS; i++)
          if (lines[i].toLowerCase().includes(needle)) hits.push(path.relative(this.root, full).split(path.sep).join("/") + ":" + (i + 1) + "  " + lines[i].trim().slice(0, 180));
      }
    }
    return hits.length ? hits.join("\n") : "Sin coincidencias en " + scanned + " archivos de texto.";
  }
}

module.exports = { Workspace };
