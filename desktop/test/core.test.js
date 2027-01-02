"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildArgs, splitArgs } = require("../src/engine");
const { cleanEngine, cleanApi, DEFAULTS } = require("../src/store");
const { pick } = require("../src/engine-assets");
const { endpoint } = require("../src/endpoint");
const { Workspace } = require("../src/workspace");
const docs = require("../src/docs");

const base = () => ({ ...DEFAULTS.engine });
const common = { file: "/m/model.gguf", alias: "model", port: 9000, key: "k", context: 0 };

test("argumentos por defecto", () => {
  const a = buildArgs(base(), common);
  assert.deepEqual(a.slice(0, 4), ["--host", "127.0.0.1", "--port", "9000"]);
  assert.ok(a.includes("--flash-attn") && a.includes("-ngl") && a[a.indexOf("-ngl") + 1] === "999");
  assert.ok(!a.includes("-ctk"));
});
test("KV cuantizada obliga a flash attention y MoE en RAM", () => {
  const a = buildArgs({ ...base(), flash: false, kvType: "q8_0", moe: -1, slots: 2, context: 4096, threads: 6, mlock: true, mmap: false }, common);
  assert.equal(a[a.indexOf("-ctk") + 1], "q8_0");
  assert.equal(a[a.indexOf("-ctv") + 1], "q8_0");
  assert.ok(a.includes("--flash-attn") && a.includes("--cpu-moe") && a.includes("--mlock") && a.includes("--no-mmap"));
  assert.equal(a[a.indexOf("-c") + 1], "8192"); // 4096 por slot
  assert.equal(a[a.indexOf("-t") + 1], "6");
  assert.equal(a[a.indexOf("-np") + 1], "2");
  assert.equal(buildArgs({ ...base(), moe: 12 }, common)[buildArgs({ ...base(), moe: 12 }, common).indexOf("--n-cpu-moe") + 1], "12");
});
test("los argumentos bloqueados no se pueden cambiar", () => {
  assert.throws(() => buildArgs({ ...base(), extra: "--host 0.0.0.0" }, common), /no se puede cambiar/);
  assert.throws(() => buildArgs({ ...base(), extra: "--api-key=x" }, common), /no se puede cambiar/);
  const a = buildArgs({ ...base(), extra: '--jinja --chat-template "a b"' }, common);
  assert.deepEqual(a.slice(-3), ["--jinja", "--chat-template", "a b"]);
});
test("splitArgs", () => {
  assert.deepEqual(splitArgs(`a "b c" 'd e' f=g`), ["a", "b c", "d e", "f=g"]);
});
test("ajustes se limpian", () => {
  const e = cleanEngine({ gpuLayers: 5000, context: 1, kvType: "x", backend: "hack", threads: "a" });
  assert.equal(e.gpuLayers, 999);
  assert.equal(e.context, 512);
  assert.equal(e.kvType, "f16");
  assert.equal(e.backend, "auto");
  assert.equal(e.threads, 0);
  assert.equal(cleanApi({ port: 80 }).port, 1024);
});
test("selección de assets de llama.cpp", () => {
  const names = [
    "llama-b13735-bin-win-cpu-x64.zip",
    "llama-b13735-bin-win-vulkan-x64.zip",
    "llama-b13735-bin-win-cuda-12.4-x64.zip",
    "llama-b13735-bin-win-cuda-13.1-x64.zip",
    "cudart-llama-bin-win-cuda-12.4-x64.zip",
    "cudart-llama-bin-win-cuda-13.1-x64.zip",
    "llama-b13735-bin-ubuntu-x64.tar.gz",
    "llama-b13735-bin-ubuntu-vulkan-x64.tar.gz",
    "llama-b13735-bin-macos-arm64.tar.gz",
  ].map((name) => ({ name }));
  assert.deepEqual(pick(names, "win32", "cpu").map((a) => a.name), ["llama-b13735-bin-win-cpu-x64.zip"]);
  assert.deepEqual(pick(names, "win32", "cuda").map((a) => a.name), ["llama-b13735-bin-win-cuda-13.1-x64.zip", "cudart-llama-bin-win-cuda-13.1-x64.zip"]);
  assert.deepEqual(pick(names, "linux", "vulkan").map((a) => a.name), ["llama-b13735-bin-ubuntu-vulkan-x64.tar.gz"]);
  assert.deepEqual(pick(names, "linux", "cuda"), []);
});
test("endpoint solo admite HTTPS o loopback", () => {
  assert.equal(endpoint("http://127.0.0.1:8080", "/models").href, "http://127.0.0.1:8080/v1/models");
  assert.equal(endpoint("https://x.example/v1/chat/completions", "/models").href, "https://x.example/v1/models");
  assert.throws(() => endpoint("http://192.168.1.5:8080", "/models"));
  assert.throws(() => endpoint("https://user:pw@x.example", "/models"));
});
test("carpeta de trabajo: búsqueda, límites y enlaces", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "milo-ws-"));
  fs.mkdirSync(path.join(dir, "src"));
  fs.mkdirSync(path.join(dir, "node_modules"));
  fs.writeFileSync(path.join(dir, "src", "a.py"), "import os\nprint('Hola Milo')\n");
  fs.writeFileSync(path.join(dir, "node_modules", "x.js"), "Hola Milo");
  fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.from([1, 0, 2]));
  const ws = new Workspace();
  ws.open(dir);
  assert.match(await ws.run("search", "hola milo"), /^src\/a\.py:2 /);
  assert.ok(!(await ws.run("search", "hola milo")).includes("node_modules"));
  assert.equal((await ws.run("list", ".")).split("\n").includes("node_modules/"), false);
  await ws.run("write", "out/n.txt", "x");
  assert.equal(fs.readFileSync(path.join(dir, "out", "n.txt"), "utf8"), "x");
  await assert.rejects(ws.run("read", "../etc/passwd"), /Ruta no válida/);
  await assert.rejects(ws.run("read", ".git/config"), /Ruta no válida/);
  fs.symlinkSync(os.tmpdir(), path.join(dir, "enlace"));
  await assert.rejects(ws.run("list", "enlace"), /Enlace no permitido/);
});
test("Word: crear y volver a leer", async () => {
  const file = path.join(os.tmpdir(), "milo-test-" + process.pid + ".docx");
  fs.writeFileSync(file, docs.wordDocument("Hola <Milo> & amigos\nSegunda línea"));
  const { text } = await docs.anyText(file);
  fs.rmSync(file);
  assert.match(text, /Hola <Milo> & amigos/);
  assert.match(text, /Segunda línea/);
});
