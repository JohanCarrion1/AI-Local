"use strict";
// Prueba de humo de Milo Desktop: se ejecuta con `electron . --smoke`.
// Comprueba interfaz, protocolo del host, motor real (si MILO_TEST_GGUF existe), API OpenAI y documentos.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { freePort } = require("./engine");
const { Workspace } = require("./workspace");
const docs = require("./docs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, label, seconds = 60) {
  const limit = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < limit) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(250);
  }
  throw new Error("Tiempo agotado esperando: " + label + (last instanceof Error ? " (" + last.message + ")" : ""));
}

async function run(host) {
  const ok = (m) => host.log("OK  " + m);
  const js = (code) => host.win.webContents.executeJavaScript(code);
  const assert = (cond, message) => {
    if (!cond) throw new Error(message);
  };

  // 1. Interfaz + puente
  await until(() => js('typeof window.receive==="function" && !!window.MiloElectron && !!window.chrome?.webview && !!document.getElementById("engineGroup")'), "interfaz cargada");
  ok("interfaz y puente window.chrome.webview");
  await until(() => js("state.models && state.models.length > 0"), "catálogo recibido");
  ok("catálogo de modelos recibido del host");
  await js('openSettings("engine")');
  const visible = await until(() => js('(()=>{const p=document.querySelector("[data-settings-panel=engine]");return !!p && !p.hidden && p.offsetParent!==null})()'), "panel del motor visible");
  assert(visible, "El panel Motor no se muestra");
  ok("panel «Motor y API local» visible");
  await until(() => js('document.getElementById("engBackend").options.length>=4'), "variantes en el panel");
  await until(() => js('document.getElementById("provSelect").options.length>=10'), "proveedores en el panel");
  await js('openSettings("providers")');
  assert(await until(() => js('(()=>{const p=document.querySelector("[data-settings-panel=providers]");return !!p && p.offsetParent!==null})()'), "panel de proveedores visible"), "panel proveedores");
  ok("panel «Proveedores de API» visible con los proveedores");
  const studio = await js('!!document.querySelector("[data-settings-panel=studio]") && document.querySelector("[data-settings-panel=studio]").offsetParent!==null');
  assert(!studio, "El panel del editor de WinForms no debe verse en Electron");
  ok("panel de WinForms oculto");

  // 2. Documentos
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "milo-smoke-docs-"));
  const pdf = path.join(tmp, "a.pdf");
  await host.writeDocument(pdf, "pdf", "Hola desde Milo\nSegunda línea");
  assert(fs.readFileSync(pdf).subarray(0, 5).toString() === "%PDF-", "El PDF no es válido");
  const back = await docs.pdfText(pdf);
  assert(/Hola desde Milo/.test(back.text), "No se pudo leer el PDF creado: " + back.text);
  ok("PDF creado y leído");
  const docx = path.join(tmp, "a.docx");
  await host.writeDocument(docx, "docx", "Informe\nResultados");
  assert(/Resultados/.test((await docs.anyText(docx)).text), "Word ida y vuelta");
  ok("Word creado y leído");

  // 3. Carpeta de trabajo por el protocolo
  fs.writeFileSync(path.join(tmp, "notas.txt"), "alfa\nbeta secreto\n");
  host.workspace.open(tmp);
  host.captured.length = 0;
  await host.handle("fs", { id: "t1", op: "search", path: "secreto" });
  const found = host.captured.find((e) => e.type === "fsresult" && e.data.id === "t1");
  assert(found && found.data.ok && /notas\.txt:2/.test(found.data.result), "búsqueda en carpeta: " + JSON.stringify(found));
  await host.handle("fs", { id: "t2", op: "read", path: "a.pdf" }).catch(() => {});
  const pdfRead = host.captured.find((e) => e.type === "fsresult" && e.data.id === "t2");
  assert(pdfRead && /Hola desde Milo/.test(pdfRead.data.result), "lectura de PDF por la carpeta");
  ok("carpeta: búsqueda y lectura de PDF");
  host.workspace.close();

  // 3b. Proveedores en la nube (servidores de prueba locales con el formato de OpenAI y de Anthropic)
  const http = require("node:http");
  const seen = [];
  const fake = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ data: [{ id: "modelo-b" }, { id: "modelo-a" }] }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (req.url.endsWith("/messages")) {
        for (const e of [
          { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "pienso" } },
          { type: "content_block_delta", delta: { type: "text_delta", text: "Hola " } },
          { type: "content_block_delta", delta: { type: "text_delta", text: "Claude" } },
          { type: "message_delta", delta: { stop_reason: "end_turn" } },
        ]) res.write("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n");
      } else {
        for (const c of [{ content: "Hola " }, { content: "OpenAI" }, {}])
          res.write("data: " + JSON.stringify({ choices: [{ delta: c, finish_reason: c.content ? null : "stop" }] }) + "\n\n");
        res.write("data: [DONE]\n\n");
      }
      res.end();
    });
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const fakeBase = "http://127.0.0.1:" + fake.address().port + "/v1";
  try {
    for (const [kind, expected] of [["openai", "Hola OpenAI"], ["anthropic", "Hola Claude"]]) {
      await host.handle("providerSave", { id: "custom", key: "sk-secreto-" + kind, base: fakeBase, kind });
      host.captured.length = 0;
      await host.handle("providerModels", { id: "custom" });
      const listed = host.captured.find((e) => e.type === "providerModels");
      assert(listed && listed.data.models.join() === "modelo-a,modelo-b", "lista de modelos " + kind);
      await host.handle("chat", { server: { url: fakeBase, model: "modelo-a" }, messages: [{ role: "system", content: "Sé breve" }, { role: "user", content: "hola" }], maxTokens: 50 });
      const last = host.captured.filter((e) => e.type === "answer").at(-1);
      assert(last && last.data.replace(/<\/?think>/g, "").endsWith(expected), "respuesta " + kind + ": " + JSON.stringify(last));
      const call = seen.filter((r) => r.body).at(-1);
      if (kind === "openai") assert(call.url === "/v1/chat/completions" && call.headers.authorization === "Bearer sk-secreto-openai" && call.body.messages[0].role === "system", "petición OpenAI");
      else assert(call.url === "/v1/messages" && call.headers["x-api-key"] === "sk-secreto-anthropic" && call.headers["anthropic-version"] && call.body.system === "Sé breve" && call.body.messages.length === 1 && call.body.max_tokens === 50, "petición Anthropic: " + JSON.stringify(call.body));
      assert(!JSON.stringify(host.captured).includes("sk-secreto"), "la clave no debe llegar a la interfaz");
      ok("proveedor en la nube (" + kind + "): modelos, chat en streaming y clave protegida");
    }
    // Sin clave guardada, una URL ajena no recibe ninguna credencial.
    host.providers.remove("custom");
    seen.length = 0;
    await host.handle("chat", { server: { url: fakeBase, model: "x" }, messages: [{ role: "user", content: "hola" }] });
    const bare = seen.filter((r) => r.body).at(-1);
    assert(!bare.headers.authorization && !bare.headers["x-api-key"], "no debe enviar credenciales sin proveedor");
    ok("sin proveedor configurado no se envían credenciales");
  } finally {
    fake.close();
  }

  // 4. Motor real
  const fixture = process.env.MILO_TEST_GGUF;
  if (!fixture) {
    host.log("AVISO: sin MILO_TEST_GGUF, se omite la prueba del motor.");
    return true;
  }
  assert(fs.existsSync(fixture), "No existe " + fixture);
  host.store.engine = { ...host.store.engine, backend: "cpu", gpuLayers: 0, context: 2048, kvType: "q8_0", threads: 2, flash: true, slots: 1, multi: true };
  host.captured.length = 0;
  const entry = await host.loadModel({ file: fixture, alias: "smoke-model" });
  assert(host.captured.some((e) => e.type === "gguf" && e.data.model === "smoke-model"), "evento gguf");
  ok("llama-server arrancó con KV q8_0 + flash attention (" + entry.backend + ")");

  // Chat por el mismo camino que la interfaz
  host.captured.length = 0;
  await host.handle("chat", {
    server: { url: entry.origin + "/v1", model: "smoke-model" },
    messages: [{ role: "user", content: "Responde solo con la palabra: hola" }],
    maxTokens: 24,
    sampling: { temp: 0.1, topK: 40, topP: 0.9, minP: 0, repeat: 1.05 },
  });
  const answers = host.captured.filter((e) => e.type === "answer");
  assert(answers.length && answers.at(-1).data.length > 0, "el chat no devolvió texto");
  assert(host.captured.some((e) => e.type === "done" && e.data === true), "falta done");
  ok("chat en streaming: " + JSON.stringify(answers.at(-1).data.slice(0, 60)));

  // 5. API OpenAI
  const port = await freePort();
  await host.handle("apiConfig", { api: { on: true, port, lan: false, key: "clave-de-prueba" } });
  assert(host.api.running, "API detenida: " + host.apiError);
  const base = "http://127.0.0.1:" + port + "/v1";
  const auth = { authorization: "Bearer clave-de-prueba", "content-type": "application/json" };
  assert((await fetch(base + "/models")).status === 401, "debe exigir clave");
  const models = await (await fetch(base + "/models", { headers: auth })).json();
  assert(models.data.some((m) => m.id === "smoke-model"), "/v1/models");
  const completion = await (await fetch(base + "/chat/completions", { method: "POST", headers: auth, body: JSON.stringify({ model: "smoke-model", messages: [{ role: "user", content: "di hola" }], max_tokens: 16 }) })).json();
  assert(completion.choices?.[0]?.message, "chat/completions sin choices: " + JSON.stringify(completion));
  const streamed = await fetch(base + "/chat/completions", { method: "POST", headers: auth, body: JSON.stringify({ model: "smoke-model", stream: true, messages: [{ role: "user", content: "di hola" }], max_tokens: 16 }) });
  const text = await streamed.text();
  assert(/^data: /m.test(text) && /\[DONE\]/.test(text), "streaming SSE: " + text.slice(0, 200));
  assert((await fetch(base + "/models", { headers: { ...auth, origin: "https://evil.example" } })).headers.get("access-control-allow-origin") === "https://evil.example", "CORS con clave");
  ok("API OpenAI: autenticación, /models, chat normal y streaming");
  await host.handle("apiConfig", { api: { on: false, port, lan: false, key: "" } });
  assert(!host.api.running, "API no se detuvo");
  // Sin clave, un navegador no puede usar el modelo.
  const open = await freePort();
  await host.handle("apiConfig", { api: { on: true, port: open, lan: false, key: "" } });
  assert(host.api.running, "API sin clave no arrancó: " + host.apiError);
  assert((await fetch("http://127.0.0.1:" + open + "/v1/models", { headers: { origin: "https://evil.example", connection: "close" } })).status === 403, "sin clave debe bloquear navegadores");
  await host.handle("apiConfig", { api: { on: false, port: open, lan: false, key: "" } });
  ok("API cerrada a páginas web cuando no hay clave");

  // 6. Descarga de memoria
  await host.handle("engineUnload", { alias: "smoke-model" });
  assert(host.engine.list().length === 0, "engineUnload");
  ok("modelo descargado de memoria");
  return true;
}

module.exports = { run };
