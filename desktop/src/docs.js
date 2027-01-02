"use strict";
const fsp = require("node:fs/promises");
const path = require("node:path");

const TEXT_LIMIT = 4_000_000;
const OFFICE = new Set([".docx", ".xlsx", ".pptx"]);

async function readText(file) {
  const info = await fsp.stat(file);
  if (info.size > TEXT_LIMIT) throw new Error("Archivo de texto demasiado grande.");
  const buffer = await fsp.readFile(file);
  if (buffer.includes(0)) throw new Error("Selecciona un archivo de texto.");
  return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
}

async function pdfText(file, limit = 24000) {
  const info = await fsp.stat(file);
  if (info.size > 32 * 1024 * 1024) throw new Error("El PDF supera los 32 MiB.");
  // pdf-parse/lib evita el código de prueba que carga el paquete raíz.
  const parse = require("pdf-parse/lib/pdf-parse.js");
  const out = await parse(await fsp.readFile(file));
  const text = String(out.text || "").trim();
  if (!text) throw new Error("PDF sin texto. Adjunta una captura con un modelo de visión.");
  return { text: text.slice(0, limit), truncated: text.length > limit };
}

function xmlText(xml) {
  return xml
    .replace(/<\/(?:w:p|a:p|row)>/g, "\n")
    .replace(/<\/(?:w:tc|c)>/g, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

// Las partes XML de un archivo de Office (lo que espera office.js en el chat).
function officeParts(file) {
  const AdmZip = require("adm-zip");
  const zip = new AdmZip(file);
  const parts = {};
  let budget = 4 * 1024 * 1024;
  for (const entry of zip.getEntries()) {
    if (!/^(word\/document|xl\/sharedStrings|xl\/worksheets\/sheet[0-9]+|ppt\/slides\/slide[0-9]+)\.xml$/.test(entry.entryName)) continue;
    budget -= entry.header.size;
    if (budget < 0) throw new Error("El contenido XML supera 4 MiB.");
    parts[entry.entryName] = entry.getData().toString("utf8");
  }
  return parts;
}

function officePlain(file) {
  const parts = officeParts(file);
  return Object.keys(parts)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((name) => xmlText(parts[name]))
    .join("\n\n");
}

// Texto de cualquier archivo que el asistente puede leer (texto plano, PDF u Office).
async function anyText(file, limit = 32000) {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".pdf") return pdfText(file, limit);
  if (OFFICE.has(ext)) {
    const text = officePlain(file);
    return { text: text.slice(0, limit), truncated: text.length > limit };
  }
  const text = await readText(file);
  return { text: text.slice(0, limit), truncated: text.length > limit };
}

function wordDocument(content) {
  const AdmZip = require("adm-zip");
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const zip = new AdmZip();
  const add = (name, xml) => zip.addFile(name, Buffer.from(xml, "utf8"));
  add(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  add(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  const paragraphs = String(content)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => '<w:p><w:r><w:t xml:space="preserve">' + esc(line) + "</w:t></w:r></w:p>")
    .join("");
  add(
    "word/document.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + paragraphs + "</w:body></w:document>",
  );
  return zip.toBuffer();
}

function documentHtml(text) {
  const esc = String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return '<!doctype html><meta charset="utf-8"><style>body{white-space:pre-wrap;overflow-wrap:anywhere;font:12pt/1.5 Arial;margin:24px}</style><body>' + esc + "</body>";
}

module.exports = { readText, pdfText, officeParts, officePlain, anyText, wordDocument, documentHtml, TEXT_LIMIT, OFFICE };
