// Copia la interfaz web compartida (la misma del APK) a bundle/ui y le añade el puente de escritorio.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const out = join(here, "..", "bundle", "ui");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, "android", "app", "src", "main", "assets"), out, { recursive: true });
cpSync(join(root, "windows", "desktop.js"), join(out, "desktop.js"));
cpSync(join(here, "..", "src", "ui-shim.js"), join(out, "ui-shim.js"));
cpSync(join(here, "..", "ui", "electron.js"), join(out, "electron.js"));

const indexFile = join(out, "index.html");
let html = readFileSync(indexFile, "utf8");
const first = '<script src="markdown.js"></script>';
const last = '<script src="imagine.js"></script>';
if (!html.includes(first) || !html.includes(last)) throw new Error("index.html cambió: no encuentro dónde insertar los scripts de escritorio.");
html = html.replace(first, '<script src="ui-shim.js"></script>\n    <script src="desktop.js"></script>\n    ' + first);
html = html.replace(last, last + '\n    <script src="electron.js"></script>');
writeFileSync(indexFile, html);
if (!existsSync(join(out, "models.json"))) throw new Error("Falta models.json en la interfaz.");
console.log("Interfaz lista en " + out);
