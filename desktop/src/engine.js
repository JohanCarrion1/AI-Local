"use strict";
const { spawn, execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const net = require("node:net");
const path = require("node:path");
const { TAG, pick, LABELS } = require("./engine-assets");

const EXE = process.platform === "win32" ? "llama-server.exe" : "llama-server";

function findBinary(dir, depth = 4) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return "";
  }
  for (const e of entries) if (e.isFile() && e.name === EXE) return path.join(dir, e.name);
  if (depth <= 0) return "";
  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink()) continue;
    const found = findBinary(path.join(dir, e.name), depth - 1);
    if (found) return found;
  }
  return "";
}

// Divide una línea de argumentos respetando comillas simples y dobles. Nunca pasa por un shell.
function splitArgs(text) {
  const out = [];
  let cur = "", quote = "", has = false;
  for (const ch of String(text)) {
    if (quote) {
      if (ch === quote) quote = "";
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = "";
      has = false;
    } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

// Argumentos que el usuario no puede cambiar desde «extra»: la seguridad del servidor local.
const LOCKED = new Set(["--host", "--port", "-m", "--model", "--api-key", "--alias", "--api-key-file", "--path", "--webui-config", "--ssl-key-file", "--ssl-cert-file"]);

function buildArgs(settings, { file, mmproj, alias, port, key, context }) {
  const s = settings;
  const slots = Math.max(1, s.slots);
  const ctx = context || s.context;
  const args = ["--host", "127.0.0.1", "--port", String(port), "-m", file, "-c", String(ctx * slots), "--alias", alias, "--api-key", key, "--no-webui"];
  if (mmproj) args.push("--mmproj", mmproj);
  args.push("-ngl", s.gpuLayers < 0 ? "999" : String(s.gpuLayers));
  if (s.threads > 0) args.push("-t", String(s.threads));
  args.push("-b", String(s.batch), "-ub", String(Math.min(s.batch, 512)));
  if (slots > 1) args.push("-np", String(slots));
  // Una caché V cuantizada exige flash attention.
  const quantized = s.kvType !== "f16";
  if (s.flash || quantized) args.push("--flash-attn", "on");
  if (quantized) args.push("-ctk", s.kvType, "-ctv", s.kvType);
  if (s.moe < 0) args.push("--cpu-moe");
  else if (s.moe > 0) args.push("--n-cpu-moe", String(s.moe));
  if (s.mlock) args.push("--mlock");
  if (!s.mmap) args.push("--no-mmap");
  const extra = splitArgs(s.extra);
  for (const arg of extra) {
    const name = arg.split("=")[0];
    if (LOCKED.has(name)) throw Object.assign(new Error("El argumento " + name + " no se puede cambiar: lo gestiona Milo."), { userError: true });
  }
  return args.concat(extra);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function nvidiaInfo() {
  return new Promise((resolve) => {
    execFile("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], { timeout: 4000, windowsHide: true }, (error, out) => {
      if (error) return resolve([]);
      resolve(
        String(out)
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => {
            const [name, mem] = l.split(",").map((x) => x.trim());
            return { name, vramGb: Number(mem) / 1024 || 0 };
          }),
      );
    });
  });
}

class Engine {
  constructor({ resources, home, store, log, notify }) {
    this.resources = resources; // carpeta con engines/<variante>
    this.home = home; // carpeta de datos del usuario
    this.store = store;
    this.log = log || (() => {});
    this.notify = notify || (() => {});
    this.loaded = new Map(); // alias -> entrada
    this.custom = ""; // llama-server elegido por el usuario
    this.installing = false;
  }

  dirs(variant) {
    return [path.join(this.resources, "engines", variant), path.join(this.home, "engines", variant)];
  }
  binary(variant) {
    for (const dir of this.dirs(variant)) {
      const found = findBinary(dir);
      if (found) return found;
    }
    return "";
  }
  variants() {
    const downloadable = { win32: ["cpu", "vulkan", "cuda"], linux: ["cpu", "vulkan"] }[process.platform] || [];
    const list = ["cpu", "vulkan", "cuda"].map((id) => ({ id, label: LABELS[id], installed: !!this.binary(id), downloadable: downloadable.includes(id) }));
    list.push({ id: "custom", label: "llama-server propio" + (this.custom ? " · " + this.custom : ""), installed: !!this.custom, downloadable: false });
    return list;
  }
  resolve(requested) {
    const want = requested || this.store.engine.backend;
    const order = want === "auto" ? ["vulkan", "cpu"] : [want];
    if (want === "auto" && this.binary("cuda")) order.unshift("cuda");
    for (const id of order) {
      const file = id === "custom" ? this.custom : this.binary(id);
      if (file) return { id, file };
    }
    throw Object.assign(new Error("No hay motor llama.cpp para «" + want + "». Instálalo en Ajustes > Motor y API local."), { userError: true });
  }

  list() {
    return [...this.loaded.values()].map((m) => ({ alias: m.alias, modelId: m.modelId, url: m.origin + "/v1", backend: m.backend, vision: !!m.mmproj, file: path.basename(m.file) }));
  }
  byOrigin(origin) {
    for (const m of this.loaded.values()) if (m.origin === origin) return m;
    return null;
  }
  byAlias(alias) {
    return this.loaded.get(alias) || null;
  }

  stop(alias) {
    const m = this.loaded.get(alias);
    if (!m) return;
    this.loaded.delete(alias);
    m.stopping = true;
    try {
      m.proc.kill();
    } catch {}
    setTimeout(() => {
      try {
        if (m.proc.exitCode === null) m.proc.kill("SIGKILL");
      } catch {}
    }, 5000).unref();
  }
  stopAll() {
    for (const alias of [...this.loaded.keys()]) this.stop(alias);
  }

  async start({ file, mmproj = null, modelId = null, alias = "", context = 0, backend = "" }) {
    const s = this.store.engine;
    alias = alias || path.basename(file).replace(/\.gguf$/i, "");
    if (!s.multi) this.stopAll();
    else this.stop(alias);
    let choice = this.resolve(backend);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.spawnServer(choice, { file, mmproj, modelId, alias, context });
      } catch (error) {
        // En modo automático, si la GPU no arranca, Milo reintenta en CPU.
        if (attempt === 0 && !backend && s.backend === "auto" && choice.id !== "cpu" && this.binary("cpu") && !error.userError) {
          this.log("El motor " + choice.id + " falló (" + error.message + "). Reintentando en CPU.");
          this.notify("Motor " + choice.id + " no disponible: se usa la CPU.");
          choice = { id: "cpu", file: this.binary("cpu") };
          continue;
        }
        throw error;
      }
    }
  }

  async spawnServer(choice, { file, mmproj, modelId, alias, context }) {
    const s = this.store.engine;
    const port = await freePort();
    const key = crypto.randomBytes(16).toString("hex");
    const args = buildArgs(s, { file, mmproj, alias, port, key, context });
    const dir = path.dirname(choice.file);
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(choice.file, 0o755);
      } catch {}
    }
    const env = { ...process.env };
    if (process.platform === "linux") env.LD_LIBRARY_PATH = dir + (env.LD_LIBRARY_PATH ? ":" + env.LD_LIBRARY_PATH : "");
    else if (process.platform === "win32") env.PATH = dir + ";" + env.PATH;
    this.log("llama-server " + args.filter((a) => a !== key).join(" "));
    const proc = spawn(choice.file, args, { cwd: dir, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    const keep = (chunk) => {
      tail = (tail + chunk.toString()).slice(-4000);
    };
    proc.stdout.on("data", keep);
    proc.stderr.on("data", keep);
    const entry = { alias, modelId, file, mmproj, port, key, origin: "http://127.0.0.1:" + port, proc, backend: choice.id, stopping: false };
    let exited = false;
    proc.once("exit", (code) => {
      exited = true;
      if (this.loaded.get(alias) === entry) {
        this.loaded.delete(alias);
        if (!entry.stopping) this.notify("El modelo «" + alias + "» se detuvo (código " + code + ").", entry);
      }
    });
    proc.once("error", (error) => {
      exited = true;
      tail += "\n" + error.message;
    });
    const limit = Date.now() + 15 * 60 * 1000;
    while (Date.now() < limit) {
      await new Promise((r) => setTimeout(r, 400));
      if (entry.stopping) throw Object.assign(new Error("Carga cancelada."), { userError: true });
      if (exited) {
        const hint = /out of memory|failed to allocate|cudaMalloc|ErrorOutOfDeviceMemory/i.test(tail)
          ? " Falta memoria: baja las capas en GPU, el contexto o usa caché KV q8_0."
          : "";
        throw new Error("llama-server se cerró al cargar el modelo." + hint + "\n" + tail.split("\n").slice(-6).join("\n"));
      }
      try {
        const res = await fetch(entry.origin + "/v1/models", { headers: { authorization: "Bearer " + key }, signal: AbortSignal.timeout(3000) });
        if (res.ok) {
          this.loaded.set(alias, entry);
          this.log("Modelo listo: " + alias + " · " + choice.id + " · " + entry.origin);
          return entry;
        }
      } catch {}
    }
    entry.stopping = true;
    proc.kill();
    throw new Error("El modelo tardó demasiado en cargar.");
  }

  // ---- descarga de variantes (p. ej. CUDA) verificada con el SHA-256 de GitHub ----
  async install(variant, progress) {
    if (this.installing) throw new Error("Ya hay una instalación en curso.");
    this.installing = true;
    try {
      const res = await fetch("https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/" + TAG, {
        headers: { "user-agent": "Milo-Desktop", accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error("GitHub respondió " + res.status + " al buscar el motor.");
      const release = await res.json();
      const assets = pick(release.assets || [], process.platform, variant);
      if (!assets.length) throw new Error("La versión " + TAG + " no incluye «" + variant + "» para este sistema.");
      const target = path.join(this.home, "engines", variant);
      const staging = target + ".nuevo";
      await fsp.rm(staging, { recursive: true, force: true });
      await fsp.mkdir(staging, { recursive: true });
      for (const asset of assets) {
        const digest = String(asset.digest || "");
        if (!/^sha256:[0-9a-f]{64}$/i.test(digest)) throw new Error("GitHub no publica el SHA-256 de " + asset.name + ".");
        const archive = path.join(staging, asset.name);
        await downloadVerified(asset.browser_download_url, archive, digest.slice(7), asset.size, (bytes, total) => progress?.(asset.name, bytes, total));
        await extract(archive, staging);
        await fsp.rm(archive, { force: true });
      }
      if (!findBinary(staging)) throw new Error("El paquete descargado no contiene llama-server.");
      await fsp.rm(target, { recursive: true, force: true });
      await fsp.rename(staging, target);
    } finally {
      this.installing = false;
    }
  }
}

async function downloadVerified(url, file, sha256, size, progress) {
  const u = new URL(url);
  if (u.protocol !== "https:" || !(u.hostname === "github.com" || u.hostname.endsWith(".githubusercontent.com")))
    throw new Error("Origen de descarga no permitido.");
  const res = await fetch(url, { headers: { "user-agent": "Milo-Desktop" } });
  if (!res.ok || !res.body) throw new Error("La descarga falló (" + res.status + ").");
  const hash = crypto.createHash("sha256");
  const out = fs.createWriteStream(file);
  let bytes = 0, last = 0;
  try {
    for await (const chunk of res.body) {
      bytes += chunk.length;
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      if (Date.now() - last > 300) {
        last = Date.now();
        progress?.(bytes, size);
      }
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  } catch (error) {
    out.destroy();
    throw error;
  }
  if (hash.digest("hex") !== sha256.toLowerCase() || (size && bytes !== size)) throw new Error("El archivo descargado no coincide con el SHA-256 publicado.");
}

async function extract(archive, folder) {
  if (/\.zip$/i.test(archive)) {
    const AdmZip = require("adm-zip");
    new AdmZip(archive).extractAllTo(folder, true);
  } else {
    await require("tar").x({ file: archive, cwd: folder });
  }
}

module.exports = { Engine, buildArgs, splitArgs, findBinary, nvidiaInfo, freePort, EXE };
