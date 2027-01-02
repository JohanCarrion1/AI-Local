"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Providers, toAnthropic, anthropicEvent, authHeaders } = require("../src/providers");

function make() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "milo-prov-"));
  const box = { secure: true };
  const enc = (t) => Buffer.from(t.split("").reverse().join(""));
  const dec = (b) => b.toString().split("").reverse().join("");
  return { home, make: () => new Providers({ home, canStore: () => box.secure, encrypt: enc, decrypt: dec }), box };
}

test("las claves se cifran en disco y se recuperan", () => {
  const { home, make: mk } = make();
  const p = mk();
  p.save("openai", { key: "sk-abc123" });
  assert.ok(!fs.readFileSync(path.join(home, "providers.bin")).toString().includes("sk-abc123"));
  const again = mk();
  assert.equal(again.keys.openai, "sk-abc123");
  assert.equal(again.list().find((x) => x.id === "openai").hasKey, true);
  assert.ok(!JSON.stringify(again.list()).includes("sk-abc123"));
});
test("sin llavero solo en memoria", () => {
  const { home, make: mk, box } = make();
  box.secure = false;
  const p = mk();
  p.save("nvidia", { key: "nvapi-1" });
  assert.ok(!fs.existsSync(path.join(home, "providers.bin")));
  assert.equal(p.match("https://integrate.api.nvidia.com/v1").key, "nvapi-1");
});
test("la clave solo se adjunta a la URL de su proveedor", () => {
  const { make: mk } = make();
  const p = mk();
  p.save("openai", { key: "sk-1" });
  assert.ok(p.match("https://api.openai.com/v1"));
  assert.ok(p.match("https://api.openai.com/v1/"));
  assert.equal(p.match("https://api.openai.com.evil.example/v1"), null);
  assert.equal(p.match("https://evil.example/v1"), null);
  assert.equal(p.match("https://api.anthropic.com/v1"), null);
});
test("proveedor propio exige HTTPS o localhost", () => {
  const { make: mk } = make();
  const p = mk();
  assert.throws(() => p.save("custom", { key: "k", base: "http://10.0.0.5/v1" }));
  assert.throws(() => p.save("custom", { key: "k", base: "https://u:p@x.example/v1" }));
  p.save("custom", { key: "k", base: "https://x.example/v1/", kind: "anthropic" });
  const c = p.list().find((x) => x.id === "custom");
  assert.equal(c.base, "https://x.example/v1");
  assert.equal(c.kind, "anthropic");
  assert.throws(() => p.save("openai", { key: "con espacios" }));
  assert.throws(() => p.save("openai", { key: "" }), /clave/);
});
test("traducción a la API de mensajes de Anthropic", () => {
  const out = toAnthropic({
    model: "claude-x",
    max_tokens: 0,
    temperature: 1.7,
    messages: [
      { role: "system", content: "A" },
      { role: "system", content: "B" },
      { role: "user", content: [{ type: "text", text: "mira" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } }] },
      { role: "assistant", content: "ok" },
    ],
  });
  assert.equal(out.system, "A\n\nB");
  assert.equal(out.max_tokens, 8192);
  assert.equal(out.temperature, 1);
  assert.deepEqual(out.messages[0].content[1], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } });
  assert.throws(() => toAnthropic({ model: "m", messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://x/y.png" } }] }] }));
});
test("eventos de Anthropic", () => {
  assert.deepEqual(anthropicEvent({ type: "content_block_delta", delta: { type: "text_delta", text: "a" } }), { content: "a" });
  assert.deepEqual(anthropicEvent({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "p" } }), { reasoning: "p" });
  assert.deepEqual(anthropicEvent({ type: "message_delta", delta: { stop_reason: "max_tokens" } }), { finish: "length" });
  assert.equal(anthropicEvent({ type: "error", error: { message: "boom" } }).error, "boom");
});
test("cabeceras de autenticación", () => {
  assert.deepEqual(authHeaders({ kind: "openai" }, "k"), { authorization: "Bearer k" });
  assert.equal(authHeaders({ kind: "anthropic" }, "k")["x-api-key"], "k");
});
