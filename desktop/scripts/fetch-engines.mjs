// Descarga los motores llama.cpp fijados en src/engine-assets.js, verifica su SHA-256 (el que publica
// GitHub para cada asset) y los deja en bundle/engines/<variante>. Uso: node fetch-engines.mjs [win32|linux] [variantes...]
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync, createWriteStream, chmodSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { TAG, pick } = require("../src/engine-assets.js");
const here = dirname(fileURLToPath(import.meta.url));
const platform = process.argv[2] || process.platform;
const variants = process.argv.slice(3).length ? process.argv.slice(3) : ["cpu", "vulkan"];
const out = join(here, "..", "bundle", "engines");

const headers = { "user-agent": "Milo-Desktop-CI", accept: "application/vnd.github+json" };
if (process.env.GITHUB_TOKEN) headers.authorization = "Bearer " + process.env.GITHUB_TOKEN;

const res = await fetch("https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/" + TAG, { headers });
if (!res.ok) throw new Error("No pude leer el release " + TAG + " de llama.cpp: HTTP " + res.status);
const release = await res.json();
console.log("Assets disponibles:\n  " + release.assets.map((a) => a.name).join("\n  "));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const manifest = [];

for (const variant of variants) {
  const assets = pick(release.assets, platform, variant);
  if (!assets.length) throw new Error("El release " + TAG + " no tiene «" + variant + "» para " + platform + ". Revisa los nombres listados arriba.");
  const folder = join(out, variant);
  mkdirSync(folder, { recursive: true });
  for (const asset of assets) {
    const digest = String(asset.digest || "");
    if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error("GitHub no publica el SHA-256 de " + asset.name);
    const file = join(folder, asset.name);
    const dl = await fetch(asset.browser_download_url, { headers: { "user-agent": "Milo-Desktop-CI" } });
    if (!dl.ok || !dl.body) throw new Error("Descarga fallida: " + asset.name + " HTTP " + dl.status);
    const hash = createHash("sha256");
    const stream = createWriteStream(file);
    let bytes = 0;
    for await (const chunk of dl.body) {
      bytes += chunk.length;
      hash.update(chunk);
      if (!stream.write(chunk)) await new Promise((r) => stream.once("drain", r));
    }
    await new Promise((r, j) => stream.end((e) => (e ? j(e) : r())));
    if (hash.digest("hex") !== digest.slice(7) || bytes !== asset.size) throw new Error("SHA-256 incorrecto en " + asset.name);
    if (/\.zip$/.test(asset.name)) {
      const AdmZip = require("adm-zip");
      new AdmZip(file).extractAllTo(folder, true);
    } else {
      await require("tar").x({ file, cwd: folder });
    }
    rmSync(file);
    manifest.push({ variant, name: asset.name, sha256: digest.slice(7), size: asset.size });
    console.log("OK " + asset.name + " (" + (bytes / 1048576).toFixed(1) + " MiB) sha256 verificado");
  }
  // Marca ejecutable en Linux.
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/^llama-/.test(e.name) && !/\.(so|dll|json|txt|md)/.test(e.name) && statSync(p).isFile()) chmodSync(p, 0o755);
    }
  };
  if (platform === "linux") walk(folder);
}
writeFileSync(join(out, "ENGINES.json"), JSON.stringify({ tag: TAG, platform, files: manifest }, null, 2));
