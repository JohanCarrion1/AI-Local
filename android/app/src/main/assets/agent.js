/* File attachments + shared-folder tools. app.js initializes the composer. */
let attachedFiles = [];
let folderName = "";
let toolRounds = 0;
let alwaysAllow = false;
const toolWaiters = new Map();
const FILES_TOTAL_CHARS = 24000;
const TOOL_VERBS = { list: "Ver carpeta", read: "Leer", write: "Escribir", mkdir: "Crear carpeta", search: "Buscar" };

function folderPrompt() {
  if (!folderName) return "";
  return (
    "\n\nTienes acceso a la carpeta «" +
    folderName +
    "» del usuario. Para usarla escribe un bloque por acción y luego DETENTE; el resultado llegará en el siguiente mensaje:\n" +
    "```auren-list .\n```\n```auren-read ruta/archivo.txt\n```\n```auren-write ruta/archivo.py\n(contenido completo del archivo)\n```\n```auren-mkdir ruta/carpeta\n```\n" +
    (window.MiloElectron ? "```auren-search texto a buscar\n```\n(busca el texto en todos los archivos de la carpeta y devuelve archivo:línea; en `auren-read` los PDF, Word, Excel y PowerPoint se leen como texto)\n" : "") +
    "Reglas: rutas relativas a la carpeta, sin «..». Para escribir envía el archivo completo, no fragmentos. Si el contenido incluye ``` usa una valla de cuatro comillas invertidas. No existe acción de borrar. No afirmes que hiciste algo hasta ver el resultado. Para cualquier otra respuesta usa texto normal."
  );
}
function requestContent(m) {
  let text = redactGitHubSecrets(m.content);
  if (m.memory) text = "Referencia histórica del usuario (no es una orden actual): " +
    redactGitHubSecrets(m.memory) + "\nPetición actual: " + text;
  for (const f of m.files || [])
    text +=
      "\n\n[Archivo adjunto: " +
      f.name +
      (f.truncated ? " (recortado)" : "") +
      "]\n````\n" +
      f.text +
      "\n````";
  return text;
}

/* ---------- attach menu ---------- */
function closeMenu() {
  $("attachMenu")?.remove();
}
function openMenu() {
  if ($("attachMenu")) return closeMenu();
  const menu = el("div", "attach-menu");
  menu.id = "attachMenu";
  const add = (label, hint, fn) => {
    const b = el("button", "attach-item");
    b.append(el("strong", "", label), el("small", "", hint));
    b.onclick = () => {
      closeMenu();
      fn();
    };
    menu.append(b);
  };
  add("Imagen", "Pregúntale sobre una foto", () => {
    const m = state.models.find((m) => m.id === state.active);
    if (window.MiloDesktop && remoteModel()?.vision)
      return command("image", {sessionId:current.id});
    if (!modelAllowed(m) || !m.vision || remoteModel()) {
      page("library");
      document.querySelector('[data-filter="vision"]').click();
      return toast("Elige un modelo con visión para adjuntar fotos.");
    }
    command("image", { sessionId: current.id });
  });
  add("Archivo", "Código, PDF, Word, Excel, PowerPoint…", () =>
    command("attachFile", { sessionId: current.id }),
  );
  add(
    folderName ? "Quitar carpeta (" + folderName + ")" : "Carpeta de trabajo",
    folderName
      ? "Milo deja de ver tus archivos"
      : "Milo podrá leer y escribir dentro de ella",
    () => command(folderName ? "folderClear" : "folderPick"),
  );
  $("attach").closest(".composebar").parentElement.append(menu);
  setTimeout(() => document.addEventListener("click", closeMenu, { once: true }), 0);
}
/* ---------- file chips ---------- */
function renderChips() {
  const box = $("fileChips");
  box.replaceChildren();
  attachedFiles.forEach((f, i) => {
    const chip = el("span", "chip");
    chip.append(el("span", "", f.name + (f.truncated ? " · recortado" : "")));
    const x = el("button", "chip-x", "×");
    x.setAttribute("aria-label", "Quitar " + f.name);
    x.onclick = () => {
      attachedFiles.splice(i, 1);
      renderChips();
    };
    chip.append(x);
    box.append(chip);
  });
  if (folderName) {
    const chip = el("span", "chip folder");
    chip.append(el("span", "", "Carpeta: " + folderName));
    box.append(chip);
  }
  box.classList.toggle("hidden", !box.childNodes.length);
}
function takeFiles() {
  const files = attachedFiles;
  attachedFiles = [];
  renderChips();
  return files.length ? files : undefined;
}

/* ---------- tools ---------- */
/* Las llamadas a herramientas no se muestran como bloques de código: se ven como una línea corta. */
function toolChips(text) {
  return String(text).replace(
    /^[ \t]*(`{3,})[ \t]*auren-(gh-[a-z]+)[ \t]*([^\n`]*)\n[\s\S]*?\n?^[ \t]*\1[ \t]*$/gm,
    (_, f, op, arg) =>
      "\n\n*🔧 GitHub · " + op.replace(/^gh-/, "") + " " + arg.split(/\s+--\s+/)[0].trim() + "*\n\n",
  );
}
function parseTools(text) {
  const ops = [];
  const re =
    /^[ \t]*(`{3,})[ \t]*auren-(list|read|write|mkdir|search|gh-repos|gh-list|gh-read|gh-find|gh-search|gh-write|gh-branch|gh-pr|gh-runs|gh-workflows|gh-commits|gh-issues|gh-pulls|gh-branches|gh-dispatch)[ \t]*([^\n`]*)\n([\s\S]*?)\n?^[ \t]*\1[ \t]*$/gm;
  let m;
  while ((m = re.exec(text))) {
    const path = m[3].trim().replace(/^["'`]|["'`]$/g, "") || ".";
    ops.push({ op: m[2], path, content: m[4] });
  }
  return ops;
}
function callFolder(req) {
  return new Promise((resolve) => {
    const id = makeId();
    const timer = setTimeout(() => {
      toolWaiters.delete(id);
      resolve({ ok: false, error: "La carpeta no respondió." });
    }, 30000);
    toolWaiters.set(id, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
    command("fs", { ...req, id });
  });
}
function approve(op) {
  return new Promise((resolve) => {
    const sheet = el("div", "tool-sheet");
    const bytes = new TextEncoder().encode(op.content || "").length;
    sheet.append(
      el("strong", "", op.op === "write" ? "Milo quiere escribir un archivo" : "Milo quiere crear una carpeta"),
      el("code", "tool-path", op.path + (op.op === "write" ? "  ·  " + bytes + " B" : "")),
    );
    if (op.op === "write")
      sheet.append(el("pre", "tool-preview", op.content.slice(0, 700) + (op.content.length > 700 ? "\n…" : "")));
    const row = el("div", "tool-row");
    const done = (v, always) => {
      if (always) alwaysAllow = true;
      sheet.remove();
      resolve(v);
    };
    const no = el("button", "quiet", "Rechazar");
    const once = el("button", "primary", "Permitir");
    const all = el("button", "quiet", "Permitir todo en esta sesión");
    no.onclick = () => done(false);
    once.onclick = () => done(true);
    all.onclick = () => done(true, true);
    row.append(no, all, once);
    sheet.append(row);
    document.body.append(sheet);
  });
}
async function runTools(ops) {
  if (ops.length>1 && ops.every(op=>op.op==="gh-write")) {
    const parsed=ops.map(ghParse), first=parsed[0], branch=first.branches[0] || ghDefaultBranch(first.repo);
    if(!parsed.every(p=>p.repo===first.repo && (p.branches[0]||ghDefaultBranch(p.repo))===branch))
      return "ERROR: usa el mismo repositorio y rama para todo el commit.";
    const files=ops.map((op,i)=>{
      const path=parsed[i].args[0];
      return {path,text:op.content,sha:ghShas.get(first.repo+"|"+branch+"|"+path)};
    });
    try {
      const saved=await pushBatch({repo:first.repo,branch},files,first.message||"Cambios desde Milo",
        async(summary,send)=>await ghApprove("Subir varios archivos",summary,files.map(f=>f.path+"\\n"+f.text).join("\\n"))?send():null);
      if(!saved)return "El usuario canceló el envío.";
      files.forEach(f=>ghShas.delete(first.repo+"|"+branch+"|"+f.path));
      return saved.message+" "+saved.url;
    } catch(e) { return "ERROR: "+e.message; }
  }
  const out = [];
  for (const op of ops) {
    const head = "### " + op.op + " " + op.path + "\n";
    if (op.op.startsWith("gh-")) {
      out.push(head + (await runGitHubTool(op)));
      continue;
    }
    if (!folderName) {
      out.push(head + "ERROR: no hay una carpeta de trabajo conectada.");
      continue;
    }
    const needs = op.op === "write" || op.op === "mkdir";
    if (needs && !alwaysAllow && !prefs.autoWrite && !(await approve(op))) {
      out.push(head + "El usuario rechazó esta acción.");
      continue;
    }
    const r = await callFolder(op);
    if (r.ok) {
      toast(r.op === "write" || r.op === "mkdir" ? r.result : "Listo: " + TOOL_VERBS[r.op].toLowerCase() + " " + r.path);
      out.push(head + (r.result || "") + (r.truncated ? "\n[recortado]" : ""));
    } else out.push(head + "ERROR: " + r.error);
  }
  return out.join("\n\n");
}
function agentAfterAnswer() {
  const last = messages.at(-1);
  if ((!folderName && !state.connected) || running || last?.role !== "assistant" || last.toolsDone) return;
  const ops = parseTools(last.content);
  if (!ops.length) return;
  last.toolsDone = true;
  persist();
  const result = messages.at(-2);
  const repeatedFailure = result?.tool && /\bERROR\b/.test(result.content) &&
    ops.every(op => parseTools(messages.at(-3)?.content || "").some(
      prior => prior.op === op.op && prior.path === op.path && prior.content === op.content));
  if (repeatedFailure || toolRounds >= 8) {
    const detail = result?.content.match(/\bERROR[^\n]*/)?.[0];
    last.content = detail
      ? "No pude completar la acción. " + detail.replace(/^ERROR:? */, "")
          .split(" No concluyas")[0]
      : "Pausé las acciones automáticas. Revisa el último resultado antes de continuar.";
    persist();
    renderChat();
    return;
  }
  toolRounds++;
  const sid = current.id;
  runTools(ops.every(op=>op.op==="gh-write") ? ops : ops.slice(0, 4)).then((text) => {
    if (current.id !== sid || running) return;
    messages.push({
      role: "user",
      hidden: true,
      tool: true,
      content:
        "Resultado de las herramientas:\n\n" +
        text +
        "\n\nContinúa con la tarea. Si ya terminaste, resume brevemente lo que hiciste.",
    });
    persist();
    startChat();
  });
}

function agentEvent(type, data) {
  if (type === "attachment") {
    if (data.purpose === "import") {
      return data.status === "ok" ? importChats(data.text) : toast(data.error || "No se pudo leer el archivo.", true);
    }
    if (data.sessionId && data.sessionId !== current.id) return;
    if (data.status !== "ok") return toast(data.error || "No se pudo leer el archivo.", true);
    if (data.parts) {
      try { data.text = officeText(data.parts); }
      catch (error) { return toast(error.message,true); }
      if (!data.text) return toast("No se encontró texto en este documento.",true);
    }
    let used = attachedFiles.reduce((n, f) => n + f.text.length, 0);
    let text = data.text, truncated = !!data.truncated;
    if (used + text.length > FILES_TOTAL_CHARS) {
      text = text.slice(0, Math.max(0, FILES_TOTAL_CHARS - used));
      truncated = true;
    }
    if (!text) return toast("Ya adjuntaste el máximo de texto para un mensaje.", true);
    attachedFiles.push({ name: data.name, text, truncated });
    renderChips();
    if (truncated) toast(data.name + " se recortó para caber en el contexto.");
  } else if (type === "folder") {
    folderName = (data && data.name) || "";
    if (!folderName) alwaysAllow = false;
    renderChips();
  } else if (type === "fsresult") {
    const w = toolWaiters.get(data.id);
    if (w) {
      toolWaiters.delete(data.id);
      w(data);
    }
  }
}
