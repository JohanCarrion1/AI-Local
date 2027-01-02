"use strict";
const http = require("node:http");
const crypto = require("node:crypto");
const { Readable } = require("node:stream");

const MAX_BODY = 32 * 1024 * 1024;

function same(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Servidor compatible con OpenAI que reparte las peticiones entre los modelos cargados.
class ApiServer {
  constructor({ engine, ensureModel, log }) {
    this.engine = engine;
    this.ensureModel = ensureModel; // (nombre) => entrada del motor; carga el modelo si está instalado
    this.log = log || (() => {});
    this.server = null;
    this.config = null;
  }
  get running() {
    return !!this.server;
  }
  url() {
    if (!this.config) return "";
    return "http://" + (this.config.lan ? "0.0.0.0" : "127.0.0.1") + ":" + this.config.port + "/v1";
  }

  async start(config) {
    await this.stop();
    if (config.lan && !config.key) throw new Error("Para abrir el servidor a la red define una clave de API.");
    const server = http.createServer((req, res) => this.handle(req, res, config).catch((error) => this.fail(res, 500, error.message)));
    server.requestTimeout = 0;
    await new Promise((resolve, reject) => {
      server.once("error", (error) => reject(new Error(error.code === "EADDRINUSE" ? "El puerto " + config.port + " ya está en uso." : error.message)));
      server.listen(config.port, config.lan ? "0.0.0.0" : "127.0.0.1", resolve);
    });
    this.server = server;
    this.config = { ...config };
    this.log("API OpenAI en " + this.url());
  }
  async stop() {
    const server = this.server;
    this.server = null;
    this.config = null;
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r()));
  }

  fail(res, status, message) {
    if (res.headersSent) return res.end();
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message, type: status >= 500 ? "server_error" : "invalid_request_error" } }));
  }

  async handle(req, res, config) {
    const origin = req.headers.origin;
    const cors = {};
    if (origin) {
      // Sin clave, cualquier página web podría usar tu modelo: solo se admite con clave.
      if (!config.key) return this.fail(res, 403, "Las peticiones desde navegadores requieren una clave de API.");
      cors["access-control-allow-origin"] = origin;
      cors["access-control-allow-headers"] = "authorization, content-type";
      cors["access-control-allow-methods"] = "GET, POST, OPTIONS";
      cors.vary = "origin";
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      return res.end();
    }
    if (config.key) {
      const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      if (!same(supplied, config.key)) return this.fail(res, 401, "Clave de API incorrecta.");
    }
    const url = new URL(req.url, "http://local");
    const route = url.pathname.replace(/^\/v1(?=\/|$)/, "").replace(/\/+$/, "") || "/";
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
    if (req.method === "GET" && (route === "/models" || route === "/")) {
      const data = this.engine.list().map((m) => ({ id: m.alias, object: "model", created: 0, owned_by: "milo" }));
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ object: "list", data }));
    }
    if (req.method === "GET" && route === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end('{"status":"ok"}');
    }
    if (req.method !== "POST" || !["/chat/completions", "/completions", "/embeddings"].includes(route))
      return this.fail(res, 404, "Ruta no admitida: " + req.method + " " + url.pathname);

    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) return this.fail(res, 413, "Petición demasiado grande.");
      chunks.push(chunk);
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return this.fail(res, 400, "JSON no válido.");
    }
    const wanted = typeof body.model === "string" ? body.model : "";
    let target = wanted ? this.engine.byAlias(wanted) : null;
    if (!target && wanted) target = await this.ensureModel(wanted).catch((error) => {
      this.log("API: " + error.message);
      return null;
    });
    if (!target) {
      const all = this.engine.list();
      if (!wanted && all.length) target = this.engine.byAlias(all[0].alias);
    }
    if (!target) return this.fail(res, 404, wanted ? "El modelo «" + wanted + "» no está cargado ni instalado." : "No hay ningún modelo cargado en Milo.");

    const abort = new AbortController();
    res.on("close", () => abort.abort());
    const upstream = await fetch(target.origin + "/v1" + route, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + target.key },
      body: JSON.stringify({ ...body, model: target.alias }),
      signal: abort.signal,
    });
    const headers = { "content-type": upstream.headers.get("content-type") || "application/json", "cache-control": "no-cache" };
    res.writeHead(upstream.status, headers);
    if (!upstream.body) return res.end();
    Readable.fromWeb(upstream.body).on("error", () => res.end()).pipe(res);
  }
}

module.exports = { ApiServer };
