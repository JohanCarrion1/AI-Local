"use strict";
const fs = require("node:fs");
const path = require("node:path");

// Proveedores en la nube. Las claves se guardan cifradas (llavero del sistema) y nunca llegan a la interfaz.
const PRESETS = [
  { id: "openai", label: "OpenAI", base: "https://api.openai.com/v1", kind: "openai" },
  { id: "anthropic", label: "Anthropic (Claude)", base: "https://api.anthropic.com/v1", kind: "anthropic" },
  { id: "nvidia", label: "NVIDIA NIM (build.nvidia.com)", base: "https://integrate.api.nvidia.com/v1", kind: "openai" },
  { id: "google", label: "Google Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", kind: "openai" },
  { id: "openrouter", label: "OpenRouter", base: "https://openrouter.ai/api/v1", kind: "openai" },
  { id: "groq", label: "Groq", base: "https://api.groq.com/openai/v1", kind: "openai" },
  { id: "deepseek", label: "DeepSeek", base: "https://api.deepseek.com/v1", kind: "openai" },
  { id: "mistral", label: "Mistral", base: "https://api.mistral.ai/v1", kind: "openai" },
  { id: "xai", label: "xAI (Grok)", base: "https://api.x.ai/v1", kind: "openai" },
  { id: "together", label: "Together AI", base: "https://api.together.xyz/v1", kind: "openai" },
  { id: "custom", label: "Otro servidor (URL propia)", base: "", kind: "openai", custom: true },
];

const ANTHROPIC_VERSION = "2023-06-01";

function trimBase(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

class Providers {
  constructor({ home, canStore, encrypt, decrypt }) {
    this.configFile = path.join(home, "providers.json");
    this.keyFile = path.join(home, "providers.bin");
    this.canStore = canStore;
    this.encrypt = encrypt;
    this.decrypt = decrypt;
    this.config = { custom: { base: "", kind: "openai" } };
    this.keys = {};
    try {
      this.config = { ...this.config, ...JSON.parse(fs.readFileSync(this.configFile, "utf8")) };
    } catch {}
    try {
      if (this.canStore()) this.keys = JSON.parse(this.decrypt(fs.readFileSync(this.keyFile)));
    } catch {
      this.keys = {};
    }
  }
  persist() {
    fs.writeFileSync(this.configFile, JSON.stringify(this.config, null, 2));
    if (this.canStore()) fs.writeFileSync(this.keyFile, this.encrypt(JSON.stringify(this.keys)), { mode: 0o600 });
  }
  preset(id) {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) throw new Error("Proveedor desconocido.");
    if (!p.custom) return p;
    return { ...p, base: trimBase(this.config.custom.base), kind: this.config.custom.kind === "anthropic" ? "anthropic" : "openai" };
  }
  list() {
    return PRESETS.map((p) => {
      const r = this.preset(p.id);
      return { id: r.id, label: r.label, base: r.base, kind: r.kind, custom: !!p.custom, hasKey: !!this.keys[p.id] };
    });
  }
  save(id, { key, base, kind }) {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) throw new Error("Proveedor desconocido.");
    if (p.custom) {
      const b = trimBase(base);
      const u = new URL(b);
      const loop = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
      if (u.username || u.password || u.search || u.hash || !(u.protocol === "https:" || (u.protocol === "http:" && loop)))
        throw new Error("La URL debe ser HTTPS (o localhost), sin credenciales.");
      this.config.custom = { base: b, kind: kind === "anthropic" ? "anthropic" : "openai" };
    }
    const secret = String(key || "").trim();
    if (secret) {
      if (/[\r\n\s]/.test(secret) || secret.length > 400) throw new Error("La clave no es válida.");
      this.keys[id] = secret;
    } else if (!this.keys[id] && !p.custom) throw new Error("Pega la clave de API.");
    this.persist();
  }
  remove(id) {
    delete this.keys[id];
    if (id === "custom") this.config.custom = { base: "", kind: "openai" };
    this.persist();
  }
  // Proveedor al que pertenece una URL de chat o de modelos, con su clave.
  match(href) {
    const url = trimBase(href);
    for (const p of PRESETS) {
      const r = this.preset(p.id);
      if (!r.base || !this.keys[p.id]) continue;
      if (url === r.base || url.startsWith(r.base + "/")) return { provider: r, key: this.keys[p.id] };
    }
    return null;
  }
}

function authHeaders(provider, key) {
  return provider.kind === "anthropic" ? { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION } : { authorization: "Bearer " + key };
}

function textOf(content) {
  return typeof content === "string" ? content : (content || []).filter((p) => p.type === "text").map((p) => p.text).join("\n");
}

// Convierte una petición estilo OpenAI al formato de la API de mensajes de Anthropic.
function toAnthropic(body) {
  const system = [];
  const messages = [];
  for (const m of body.messages) {
    if (m.role === "system") {
      system.push(textOf(m.content));
      continue;
    }
    let content = m.content;
    if (Array.isArray(content)) {
      content = content.map((part) => {
        if (part.type === "image_url") {
          const match = /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(part.image_url?.url || "");
          if (!match) throw new Error("Solo se admiten imágenes adjuntas locales.");
          return { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } };
        }
        return { type: "text", text: part.text ?? "" };
      });
    } else content = String(content ?? "");
    if (m.role !== "user" && m.role !== "assistant") continue;
    messages.push({ role: m.role, content });
  }
  const out = { model: body.model, max_tokens: body.max_tokens > 0 ? body.max_tokens : 8192, messages, stream: true };
  if (system.length) out.system = system.join("\n\n");
  if (typeof body.temperature === "number") out.temperature = Math.min(1, Math.max(0, body.temperature));
  return out;
}

// Un evento SSE de Anthropic -> { content, reasoning, finish, error }
function anthropicEvent(json) {
  const out = {};
  if (json.type === "content_block_delta") {
    if (json.delta?.type === "text_delta") out.content = json.delta.text;
    else if (json.delta?.type === "thinking_delta") out.reasoning = json.delta.thinking;
  } else if (json.type === "message_delta" && json.delta?.stop_reason) {
    out.finish = { end_turn: "stop", stop_sequence: "stop", max_tokens: "length", refusal: "content_filter" }[json.delta.stop_reason] || json.delta.stop_reason;
  } else if (json.type === "error") out.error = json.error?.message || "Error del proveedor.";
  return out;
}

module.exports = { Providers, PRESETS, authHeaders, toAnthropic, anthropicEvent, trimBase };
