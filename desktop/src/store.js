"use strict";
const fs = require("node:fs");
const path = require("node:path");

const DEFAULTS = {
  engine: {
    backend: "auto",
    gpuLayers: -1,
    context: 8192,
    kvType: "f16",
    threads: 0,
    batch: 2048,
    moe: 0,
    slots: 1,
    flash: true,
    mlock: false,
    mmap: true,
    multi: false,
    extra: "",
  },
  api: { on: false, port: 8787, lan: false, key: "" },
};

function clamp(value, min, max, fallback) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function cleanEngine(input = {}) {
  const e = { ...DEFAULTS.engine, ...input };
  return {
    backend: ["auto", "cpu", "vulkan", "cuda", "custom"].includes(e.backend) ? e.backend : "auto",
    gpuLayers: clamp(e.gpuLayers, -1, 999, -1),
    context: clamp(e.context, 512, 1048576, 8192),
    kvType: ["f16", "q8_0", "q4_0"].includes(e.kvType) ? e.kvType : "f16",
    threads: clamp(e.threads, 0, 256, 0),
    batch: clamp(e.batch, 32, 8192, 2048),
    moe: clamp(e.moe, -1, 999, 0),
    slots: clamp(e.slots, 1, 32, 1),
    flash: !!e.flash,
    mlock: !!e.mlock,
    mmap: e.mmap !== false,
    multi: !!e.multi,
    extra: String(e.extra || "").slice(0, 500),
  };
}

function cleanApi(input = {}) {
  const a = { ...DEFAULTS.api, ...input };
  return {
    on: !!a.on,
    port: clamp(a.port, 1024, 65535, 8787),
    lan: !!a.lan,
    key: String(a.key || "").trim().slice(0, 200),
  };
}

class Store {
  constructor(folder) {
    this.file = path.join(folder, "settings.json");
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      saved = {};
    }
    this.engine = cleanEngine(saved.engine);
    this.api = cleanApi(saved.api);
    this.custom = typeof saved.custom === "string" ? saved.custom : "";
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ engine: this.engine, api: this.api, custom: this.custom }, null, 2));
  }
}

module.exports = { Store, cleanEngine, cleanApi, DEFAULTS };
