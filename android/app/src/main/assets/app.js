"use strict";
const $ = (id) => document.getElementById(id);
const command = (action, data = {}) => {
  if (window.Native) Native.command(action, JSON.stringify(data));
};
function readJSON(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") || fallback;
  } catch (_) {
    return fallback;
  }
}
const defaultPrefs = {
  name: "",
  accent: "#ff9a62",
  mode: "dark",
  defaultModel: "",
  autoLoad: false,
  thinking: false,
  context: 2048,
  response: 2048,
  instructions: "Eres un asistente útil. Responde en español con precisión.",
  showStats: false,
  imageTokens: 256,
  responseStyle: "direct",
  creativity: "balanced",
  autoWrite: false,
};
let prefs = { ...defaultPrefs, ...readJSON("preferences.v1", {}) };
if (!/^#[0-9a-f]{6}$/i.test(prefs.accent)) prefs.accent = defaultPrefs.accent;
if (!["dark", "light", "system"].includes(prefs.mode)) prefs.mode = "dark";
if (![512, 1024, 2048, 4096].includes(Number(prefs.context)))
  prefs.context = 1024;
if (![256, 512, 1024, 2048, 4096].includes(Number(prefs.response)))
  prefs.response = 2048;
// One-time raise of the old 1024/1024 defaults, which cut long code answers.
if (!prefs.limitsV3) {
  prefs.limitsV3 = true;
  prefs.context = Math.max(Number(prefs.context) || 0, 2048);
  prefs.response = Math.max(Number(prefs.response) || 0, 2048);
  try {
    localStorage.setItem("preferences.v1", JSON.stringify(prefs));
  } catch (_) {}
}
prefs.name = String(prefs.name || "").slice(0, 40);
prefs.instructions = String(
  prefs.instructions || defaultPrefs.instructions,
).slice(0, 4000);
const SECTIONS = ["chat", "code", "imagine"];
let section = "chat",
  lastChatSection = "chat";
try {
  const saved = localStorage.getItem("auren.section");
  if (SECTIONS.includes(saved)) section = saved;
  const savedChat = localStorage.getItem("auren.chatSection");
  if (savedChat === "code") lastChatSection = "code";
  if (section === "code") lastChatSection = "code";
} catch (_) {}
function chatSection() {
  return section === "imagine" ? lastChatSection : section;
}
// Chat uses chat, reasoning and vision models; Code uses code models only.
function modelAllowed(model, sec = chatSection()) {
  return !!model && model.kind !== "image" && (sec === "code") === (model.kind === "code");
}
function modelsForSection(sec = chatSection()) {
  return state.models.filter((m) => modelAllowed(m, sec));
}
function prefModel(sec = chatSection()) {
  return (prefs.defaultModels || {})[sec] || "";
}
function activeAllowed() {
  if (remoteModel()) return true;
  return modelAllowed(state.models.find((m) => m.id === state.active));
}
if (!prefs.defaultModels)
  prefs.defaultModels = { chat: prefs.defaultModel || "", code: "" };
let store = readJSON("conversations.v1", { currentId: "", sessions: [] });
if (!Array.isArray(store.sessions)) store = { currentId: "", sessions: [] };
store.sessions = store.sessions
  .filter((s) => s && typeof s.id === "string" && Array.isArray(s.messages))
  .map((s) => ({
    ...s,
    title: typeof s.title === "string" ? s.title : "Conversación guardada",
    messages: s.messages.filter(
      (m) =>
        m &&
        ["user", "assistant"].includes(m.role) &&
        typeof m.content === "string",
    ),
  }));
if (!store.sessions.length) {
  const legacy = readJSON("chat", []);
  if (Array.isArray(legacy) && legacy.length)
    store.sessions.push({
      id: makeId(),
      title: "Conversación guardada",
      modelId: localStorage.getItem("chatModel") || "",
      messages: legacy,
      updatedAt: Date.now(),
    });
}
function makeId() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)
  );
}
function blankSession() {
  return {
    id: makeId(),
    title: "Nuevo chat",
    section: chatSection(),
    modelId: "",
    messages: [],
    updatedAt: Date.now(),
  };
}
if (!store.sessions.length) store.sessions.push(blankSession());
const inSection = (s) => !s.archived && (s.section || "chat") === chatSection();
let current =
  store.sessions.find((s) => s.id === store.currentId && inSection(s)) ||
  store.sessions
    .filter(inSection)
    .sort((x, y) => y.updatedAt - x.updatedAt)[0];
if (!current) {
  current = blankSession();
  store.sessions.push(current);
}
store.currentId = current.id;
let messages = current.messages,
  conversationModel = current.modelId || "";
let state = { models: [], installed: [], ram: 0, available: 0 },
  filter = "all",
  imagePreparing = false,
  imageFailed = false,
  running = false,
  operationKind = null,
  loadingModelId = "",
  attachment = false,
  answer = "",
  fileSha = "",
  opened = null,
  pending = null,
  currentPage = "chat",
  drawerOpen = false,
  nativeSystemDark = null,
  autoLoadAttempted = false;
let operationStatus = "",
  operationStarted = 0,
  busyTimer = null,
  chatFailure = current.failure || null,
  operationStopped = false;
let finishReason = "";
let resumeAfterLoad = false;
let recoveringPending = !!current.pending,
  loadRequestId = "";
const handledNativeJobs = new Set();
let nativeInstance = "",
  nativeRevision = -1,
  latestInference = null,
  initialInference = null;
const downloads = new Map();
$("contextTokens").value = String(prefs.context);
$("responseTokens").value = String(prefs.response);
function savePrefs() {
  try {
    localStorage.setItem("preferences.v1", JSON.stringify(prefs));
    $("settingsStatus").textContent = "Guardado en este dispositivo.";
    return true;
  } catch (_) {
    $("settingsStatus").textContent =
      "No se pudieron guardar los ajustes. Revisa el espacio disponible.";
    return false;
  }
}
function saveConversations() {
  try {
    store.currentId = current.id;
    localStorage.setItem("conversations.v1", JSON.stringify(store));
    localStorage.setItem("chat", JSON.stringify(messages));
    localStorage.setItem("chatModel", conversationModel);
  } catch (_) {
    toast(
      "No se pudo guardar el historial. Revisa el almacenamiento del teléfono.",
      true,
    );
  }
}
function persist() {
  current.messages = messages;
  current.modelId = conversationModel;
  current.title =
    (messages.find(m => m.role === "user" && !m.hidden) || messages.find(m => m.role === "assistant" && !m.hidden))
      ?.content.replace(/\s+/g, " ")
      .trim()
      .slice(0, 64) || "Nuevo chat";
  current.updatedAt = Date.now();
  saveConversations();
  renderHistory();
}
function page(id) {
  if (!["chat", "library", "imagine"].includes(id)) return;
  if (id === "chat" && section === "imagine") section = lastChatSection;
  if (id === "imagine") section = "imagine";
  if (id !== "library") {
    lastChatSection = chatSection();
    try {
      localStorage.setItem("auren.section", section);
      localStorage.setItem("auren.chatSection", lastChatSection);
    } catch (_) {}
  }
  if (id === "library") {
    filter = "all";
    $("modelSearch").value = "";
    renderModels();
  }
  currentPage = id;
  closeDrawer();
  if ($("settings").open) $("settings").close();
  if ($("modelPicker").open) $("modelPicker").close();
  document
    .querySelectorAll(".page")
    .forEach((p) => p.classList.toggle("hidden", p.id !== id));
  document
    .querySelectorAll("[data-page]")
    .forEach((b) => b.classList.toggle("current", b.dataset.page === id));
  document
    .querySelectorAll("[data-section]")
    .forEach((b) =>
      b.classList.toggle(
        "current",
        id !== "library" && b.dataset.section === section,
      ),
    );
  if (id === "library") $("library").scrollTop = 0;
  $("app").dataset.page = id;
  updateHeader();
  if (id === "chat") renderChat();
}
function openDrawer() {
  $("drawer").classList.remove("hidden");
  $("drawerBackdrop").classList.remove("hidden");
  $("app").inert = true;
  drawerOpen = true;
  $("menuToggle").setAttribute("aria-expanded", "true");
  renderHistory();
  $("closeDrawer").focus();
}
function closeDrawer() {
  if (!drawerOpen) return;
  $("drawer").classList.add("hidden");
  $("drawerBackdrop").classList.add("hidden");
  $("app").inert = false;
  drawerOpen = false;
  $("menuToggle").setAttribute("aria-expanded", "false");
  $("menuToggle").focus();
}
$("menuToggle").onclick = openDrawer;
$("closeDrawer").onclick = closeDrawer;
$("drawerBackdrop").onclick = closeDrawer;
document.querySelectorAll("[data-page]").forEach(
  (b) =>
    (b.onclick = () => {
      page(b.dataset.page);
    }),
);
function setSection(sec) {
  if (!SECTIONS.includes(sec)) return;
  if (running && sec !== section)
    return toast("Espera a que termine la respuesta actual.");
  if (sec === "imagine") {
    page("imagine");
    renderHistory();
    return;
  }
  section = sec;
  lastChatSection = sec;
  if (!inSection(current)) {
    const mine = store.sessions
      .filter(inSection)
      .sort((x, y) => y.updatedAt - x.updatedAt);
    if (mine.length) switchSession(mine[0].id);
    else newConversation();
  } else page("chat");
  renderHistory();
  if (!running && !activeAllowed()) {
    const preferred = state.models.find(
      (m) => m.id === prefModel() && state.installed.includes(m.id),
    );
    if (preferred && !window.MiloDesktop) beginLoad(preferred);
  }
}
document
  .querySelectorAll("[data-section]")
  .forEach((b) => (b.onclick = () => setSection(b.dataset.section)));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && drawerOpen) {
    event.preventDefault();
    closeDrawer();
  }
  if (event.key === "Tab" && drawerOpen) {
    const controls = [
      ...$("drawer").querySelectorAll("button:not(:disabled),input"),
    ];
    const first = controls[0],
      last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});
window.handleBack = () => {
  const viewer = document.querySelector(".file-viewer[open], .message-dialog[open]");
  if (viewer) { viewer.close(); return true; }
  for (const id of ["confirm", "modelPicker", "settings"])
    if ($(id).open) {
      if (id === "settings" && window.MiloSettings.back()) return true;
      if (id === "modelPicker") resumeAfterLoad = false;
      $(id).close();
      return true;
    }
  if (drawerOpen) {
    closeDrawer();
    return true;
  }
  if (currentPage === "imagine") {
    setSection("chat");
    return true;
  }
  if (currentPage !== "chat") {
    page(section === "imagine" ? "imagine" : "chat");
    return true;
  }
  return false;
};
function renderHistory() {
  const root = $("chatHistory");
  root.replaceChildren();
  const items = store.sessions
    .slice()
    .sort((a,b) => prefs.historyOrder==="Alfabético" ? a.title.localeCompare(b.title,"es") :
      prefs.historyOrder==="Más antiguas" ? a.updatedAt-b.updatedAt : b.updatedAt-a.updatedAt)
    .filter(s => inSection(s) && s.messages.some(m => !m.hidden && (m.role === "user" || (s.hadUserMessage && m.role === "assistant"))));
  for (const session of items) {
    const b = el(
      "button",
      "history-item" + (session.id === current.id ? " selected" : ""),
    );
    b.append(el("span", "history-icon", "◌"), el("span", "", session.title));
    b.disabled = running;
    b.onclick = () => switchSession(session.id);
    root.append(b);
  }
  if (!items.length)
    root.append(
      el("small", "history-empty", "Aún no hay conversaciones."),
    );
}
function switchSession(id) {
  if (running)
    return toast("Detén la respuesta antes de cambiar de conversación.");
  const next = store.sessions.find((s) => s.id === id);
  if (!next) return;
  current = next;
  resumeAfterLoad = false;
  messages = current.messages;
  conversationModel = current.modelId || "";
  answer = "";
  chatFailure = current.failure || null;
  command("clearImage");
  setAttachment(null);
  saveConversations();
  renderHistory();
  page("chat");
}
function newConversation() {
  if (running) return toast("Detén la respuesta antes de abrir otro chat.");
  persist();
  resumeAfterLoad = false;
  if (!current.messages.length && !current.pending && !current.archived)
    store.sessions = store.sessions.filter(s => s !== current);
  current = blankSession();
  current.modelId = (activeAllowed() && state.active) || prefModel() || "";
  store.sessions.push(current);
  messages = current.messages;
  conversationModel = current.modelId;
  answer = "";
  chatFailure = null;
  command("clearImage");
  setAttachment(null);
  saveConversations();
  renderHistory();
  page("chat");
  $("prompt").value = "";
  autoSize();
}
$("newChat").onclick = newConversation;
$("drawerNewChat").onclick = newConversation;
function updateHeader() {
  if (currentPage === "library" || section === "imagine") {
    $("activeModel").textContent = sectionName();
    $("modelState").textContent = currentPage === "library" ? "Volver ‹" : "Modelos de imágenes ⌄";
    return;
  }
  const m = state.models.find((m) => m.id === (loadingModelId || state.active));
  const usable = modelAllowed(m) ? m : null;
  $("activeModel").textContent =
    currentPage === "chat"
      ? remoteModel()?.model || usable?.name || (chatSection() === "code" ? "Milo Code" : "Milo")
      : currentPage === "library"
        ? "Modelos"
        : "Imágenes";
  $("modelState").textContent =
    operationKind === "load"
      ? operationStatus || "Cargando…"
      : remoteModel() ? "Servidor · "+new URL(remoteModel().url).host+" ⌄"
      : usable
        ? "En tu dispositivo ⌄"
        : "Elegir modelo ⌄";
}
function beginLoad(model) {
  if(remoteModel() && !running) useDevice();
  if (running) return toast("Hay una respuesta o carga en curso.");
  if ($("modelPicker").open) $("modelPicker").close();
  loadingModelId = model.id;
  loadRequestId = makeId();
  chatFailure = null;
  setBusy(true, "load");
  toast("Cargando " + model.name + "…");
  updateHeader();
  command("load", {
    id: model.id,
    context: contextFor(model),
    imageTokens: prefs.imageTokens === 512 ? 512 : 256,
    requestId: loadRequestId,
    sessionId: current.id,
  });
  page("chat");
}
function loadDefault() {
  const model = [current.modelId, prefModel()]
    .map((id) =>
      state.models.find(
        (m) =>
          m.id === id && state.installed.includes(m.id) && modelAllowed(m),
      ),
    )
    .find(Boolean);
  if (model) beginLoad(model);
  else openPicker();
}
function openPicker() {
  closeDrawer();
  renderPicker();
  $("modelPicker").showModal();
}
$("modelSwitch").onclick = () => {
  if (currentPage === "library") return page(section === "imagine" ? "imagine" : "chat");
  if (section === "imagine") return page("library");
  if (!remoteModel()) return openPicker();
  openSettings("server");
};
$("closePicker").onclick = () => {
  resumeAfterLoad = false;
  $("modelPicker").close();
};
$("browseModels").onclick = () => page("library");
function renderPicker() {
  const root = $("installedModels");
  root.replaceChildren();
  const installed = modelsForSection().filter((m) =>
    state.installed.includes(m.id),
  );
  for (const m of installed) {
    const b = el("button", "installed-model");
    b.append(
      el("strong", "", m.name),
      el("small", "", m.quant + (state.active === m.id ? " · Cargado" : "")),
    );
    b.disabled = running;
    b.onclick = () => {
      if (configurationMatches(m)) {
        page("chat");
        return;
      }
      beginLoad(m);
    };
    root.append(b);
  }
  if (!installed.length)
    root.append(
      el(
        "p",
        "muted",
        chatSection() === "code"
          ? "Descarga un modelo de código para programar en tu teléfono."
          : "Descarga un modelo para empezar a conversar en tu teléfono.",
      ),
    );
}
function renderDefaultOptions() {
  const signature = state.installed.join("|") + "|" + state.models.length;
  for (const [id, sec] of [
    ["defaultModel", "chat"],
    ["defaultModelCode", "code"],
  ]) {
    const select = $(id);
    if (select.dataset.signature !== signature) {
      select.dataset.signature = signature;
      select.replaceChildren();
      const empty = el(
        "option",
        "",
        sec === "code" ? "Elegir al programar" : "Elegir al conversar",
      );
      empty.value = "";
      select.append(empty);
      for (const m of modelsForSection(sec).filter((m) =>
        state.installed.includes(m.id),
      )) {
        const opt = el("option", "", m.name);
        opt.value = m.id;
        select.append(opt);
      }
    }
    select.value = prefModel(sec);
  }
}
const githubTokenPattern =
  /github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}/g;
function redactGitHubSecrets(text) {
  return String(text).replace(githubTokenPattern, "[token de GitHub oculto]");
}
function workspaceReference(workspace) {
  if (!workspace) return null;
  return Object.fromEntries(
    ["repo", "branch", "path", "sha"].map((key) => [
      key,
      String(workspace[key] || ""),
    ]),
  );
}
function sameWorkspace(a, b) {
  return (
    !!a && !!b && ["repo", "branch", "path"].every((key) => a[key] === b[key])
  );
}
function openGitHubSetup(workspace = null) {
  openSettings("github");
  if (!state.connected) $("token").focus();
  else if (workspace) {
    $("branch").value = workspace.branch;
    $("filepath").value = workspace.path;
    if ([...$("repoSelect").options].some((o) => o.value === workspace.repo))
      $("repoSelect").value = workspace.repo;
    else {
      const option = el("option", "", workspace.repo);
      option.value = workspace.repo;
      option.dataset.branch = workspace.branch;
      $("repoSelect").append(option);
      $("repoSelect").value = workspace.repo;
    }
    $(sameWorkspace(opened, workspace) && fileSha ? "editor" : "read").focus();
  } else $("repoSelect").focus();
}
function wantsGitHubSetup(text) {
  text = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return (
    /\bgit\s*hub\b/i.test(text) &&
    /\b(conect\w*|vincul\w*|token|cuenta|acces\w*|repo(?:sitorio)?s?|edit\w*|modific\w*)\b/i.test(
      text,
    ) &&
    !/\b(explica\w*|ejemplo\w*|implementa\w*|funci[oó]n|script|api|tutorial)\b/i.test(
      text,
    )
  );
}
function githubGuide() {
  const box = el("section", "github-guide");
  box.append(
    el("small", "", "GITHUB · INTEGRACIÓN DE AUREN"),
    el(
      "strong",
      "",
      state.connected
        ? "Tu cuenta está configurada"
        : "Conecta tu cuenta para empezar",
    ),
    el(
      "p",
      "",
      state.connected
        ? "Abre un repositorio y un archivo. Pulsa Usar archivo en el chat para pedir cambios, revisar la propuesta y guardar un commit."
        : "Añade tu token en la pantalla GitHub. Después podrás abrir archivos, pedir cambios a la IA y revisarlos antes de guardarlos.",
    ),
  );
  const button = el(
    "button",
    "secondary github-setup",
    state.connected ? "Elegir archivo en GitHub" : "Conectar GitHub",
  );
  button.onclick = () => openGitHubSetup();
  box.append(button);
  return box;
}
function updateWorkspace() {
  const workspace = current.workspace;
  $("workspaceContext").classList.toggle("hidden", !workspace);
  $("workspaceLabel").textContent = workspace
    ? "GitHub · " + workspace.repo + "/" + workspace.path
    : "";
  $("workspaceLabel").title = workspace
    ? workspace.branch + " · copia del archivo en este chat"
    : "";
}
$("workspaceLabel").onclick = () => openGitHubSetup(current.workspace);
$("removeWorkspace").onclick = () => {
  if (!running) {
    current.workspace = null;
    persist();
    updateWorkspace();
  }
};
$("createToken").onclick = () => command("tokenHelp");
const CODE_TYPES = {
  excel: "xlsx", xls: "xlsx", xlsx: "xlsx", powerpoint: "pptx", ppt: "pptx", pptx: "pptx",
  doc: "docx", ps: "ps1", vba: "bas", vbnet: "vb", visualbasic: "vb", dotnet: "cs",
  pdf: "pdf", word: "docx", docx: "docx", csv: "csv",
  python: "py", py: "py", html: "html", css: "css", javascript: "js", js: "js", node: "js",
  typescript: "ts", ts: "ts", json: "json", java: "java", kotlin: "kt", kt: "kt", c: "c",
  cpp: "cpp", "c++": "cpp", csharp: "cs", cs: "cs", "c#": "cs", go: "go", rust: "rs", rs: "rs",
  php: "php", ruby: "rb", rb: "rb", bash: "sh", sh: "sh", shell: "sh", zsh: "sh", sql: "sql",
  xml: "xml", yaml: "yml", yml: "yml", markdown: "md", md: "md", powershell: "ps1", ps1: "ps1",
  bat: "bat", batch: "bat", swift: "swift", dart: "dart", lua: "lua", r: "r", txt: "txt", text: "txt",
};
const CODE_MIME = {
  html: "text/html", css: "text/css", json: "application/json", xml: "text/xml",
  md: "text/markdown", txt: "text/plain",
};
const FILE_LABELS = {
  py: "Python", js: "JavaScript", ts: "TypeScript", sh: "Shell", ps1: "PowerShell",
  xlsx: "Excel", pptx: "PowerPoint", bas: "VBA", vb: "Visual Basic", docx: "Word", pdf: "PDF", md: "Markdown", txt: "Texto", kt: "Kotlin", cs: "C#",
  cpp: "C++", rs: "Rust", rb: "Ruby", java: "Java",
};
function blockFile(box, index) {
  const code = box._code;
  const lang = box._lang.toLowerCase();
  const named = box._hint.match(/([\w-][\w.-]*\.([a-z0-9]{1,8}))\b/i);
  let ext = Object.prototype.hasOwnProperty.call(CODE_TYPES, lang) ? CODE_TYPES[lang] : "";
  if (!ext || ext === "txt" || (ext === "md" && /^(pdf|docx|xlsx|pptx)$/i.test(named?.[2]))) {
    if (named) ext = named[2].toLowerCase();
    else if (/^\s*<(!doctype html|html)/i.test(code)) ext = "html";
    else if (/^#!.*python|^def \w+\(|^print\(/m.test(code)) ext = "py";
    else if (/^#!.*\b(bash|sh)\b/.test(code)) ext = "sh";
    else if (!ext && /^[a-z0-9]{1,8}$/.test(lang)) ext = lang;
  }
  ext = ({doc:"docx",xls:"xlsx",ppt:"pptx"})[ext] || ext || "txt";
  const base = ext === "html" ? "index" : ["pdf","docx","xlsx","pptx","txt"].includes(ext) ? "documento" : "codigo";
  const name = named && named[2].toLowerCase() === ext ? named[1] :
    base + (index && base !== "index" ? "-" + (index + 1) : "") + "." + ext;
  return { code, name, ext, label: FILE_LABELS[ext] || ext.toUpperCase() };
}
async function exportContent(format, content, title, mime) {
  try {
    if (format === "xlsx" || format === "pptx")
      content = await Office.encode(format,content);
    command("export", {format,content,title,mime});
  } catch (error) {
    toast("No se pudo crear el archivo. " + error.message,true);
  }
}
function downloadFile(file) {
  const {name, code, ext} = file;
  const format = ["docx", "pdf", "xlsx", "pptx"].includes(ext) ? ext : "raw";
  exportContent(format,code,format === "raw" ? name : name.slice(0,-ext.length-1),
    CODE_MIME[ext] || "application/octet-stream");
}
const FILE_ICONS = {
  edit: "M4 16 16 4l4 4L8 20H4z M13 7l4 4M12 20h8",
  select: "M4 8V4h5m6 0h5v4M4 16v4h5m6 0h5v-4M9 8h6m-3 0v8m-3 0h6",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  speaker: "M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14",
  like: "M3 10h4v11H3zM7 10l5-8q4 0 2 7h5q3 0 2 4l-2 7H7",
  share: "M3 20Q3 8 14 8V3l8 9-8 8v-5Q7 14 3 20Z",
  retry: "M4 4v6h6m10 10v-6h-6M4 10a8 8 0 0 1 15-2M20 14a8 8 0 0 1-15 2",
  bulb: "M9 18h6c0-4 4-4 4-9a7 7 0 0 0-14 0c0 5 4 5 4 9zM10 21h4M12 18v-7l-2-2m2 2 2-2",
  copy: "M9 9h11v12H9z M5 16H3V3h12v2",
  expand: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
  back: "M20 12H4m7-7-7 7 7 7",
  more: "M5 12h.1M12 12h.1M19 12h.1",
};
function fileButton(icon, label, action) {
  const btn = el("button", "file-action file-" + icon);
  btn.type = "button";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.append(messageIcon(icon));
  btn.onclick = action;
  return btn;
}
function messageIcon(icon) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 24 24");
  const path = document.createElementNS(svg.namespaceURI,"path");
  path.setAttribute("d",FILE_ICONS[icon]);
  svg.append(path);
  return svg;
}
function openFile(file, source) {
  const dialog = el("dialog", "file-viewer");
  dialog.setAttribute("aria-label",file.name);
  const head = el("div","md-codehead");
  const back = fileButton("back","Volver al chat",()=>dialog.close());
  head.append(back);
  if (source) {
    head.append(el("strong","md-lang",file.name));
  } else {
    const formats = el("select");
    formats.setAttribute("aria-label","Formato de descarga");
    for (const ext of ["pdf","docx","xlsx","pptx","md","html","txt"])
      formats.add(new Option(FILE_LABELS[ext] || ext.toUpperCase(),ext));
    formats.value = file.ext;
    formats.onchange = () => file.ext = formats.value;
    head.append(formats);
  }
  const download = fileButton("download","Descargar",()=>{
    if (source) downloadFile(file);
    else exportContent(file.ext,file.code,file.name);
  });
  download.append("Descargar");
  head.append(fileButton("copy","Copiar",()=>mdHandlers.copy(file.code)),download);
  const body = source ? source.cloneNode(true) : el("pre","message-code full-response",file.code);
  dialog.append(head,body);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
}
function fileToolbar(box, index) {
  const file = blockFile(box,index);
  const head = box.querySelector(".md-codehead");
  const title = el("span","md-lang",file.label + " · ." + file.ext);
  title.title = file.name;
  head.append(title,
    fileButton("download","Descargar " + file.name,()=>downloadFile(file)),
    fileButton("expand","Maximizar " + file.name,()=>openFile(file,box.querySelector("pre"))),
    fileButton("copy","Copiar",()=>mdHandlers.copy(file.code)));
}
// Reasoning models write their thoughts between <think> and </think>; keep them out of the answer.
function splitThinking(text) {
  const close = text.indexOf("</think>");
  if (close >= 0 && (text.trimStart().startsWith("<think>") || !text.slice(0,close).includes("```")))
    return {
      thinking: text
        .slice(0, close)
        .replace(/^\s*<think>\s*/, "")
        .trim(),
      answer: text.slice(close + 8).replace(/^\s+/, ""),
      open: false,
    };
  const head = text.trimStart();
  if (head.startsWith("<think>"))
    return { thinking: head.slice(7).replace(/<\/?(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?$/, "").trim(), answer: "", open: true };
  if (head.length > 0 && head.length < 7 && "<think>".startsWith(head))
    return { thinking: "", answer: "", open: true };
  return { thinking: "", answer: text, open: false };
}
function thinkingBlock(text, active = false) {
  const box = el("details", "thinking");
  const summary = el("summary");
  summary.append(messageIcon("bulb"), el("span"));
  box.append(summary, el("div"));
  updateThought(box, text, active);
  return box;
}
function updateThought(box, text, active) {
  box.hidden = !active && !text;
  const summary = box.firstChild;
  const label = active ? "Pensando…" : "Pensamiento completado";
  if (summary.lastChild.textContent !== label) summary.lastChild.textContent = label;
  summary.onclick = text ? null : e => e.preventDefault();
  summary.setAttribute("aria-disabled", String(!text));
  if (box.lastChild.textContent !== text) box.lastChild.textContent = text;
}
function messageContent(text) {
  const root = Md.render(toolChips(text));
  Md.wire(root, mdHandlers);
  return root;
}
const mdHandlers = {
  fileToolbar,
  copy: async (code) => {
    try {
      await navigator.clipboard.writeText(code);
      toast("Contenido copiado.");
    } catch (_) {
      toast("No se pudo copiar el contenido.", true);
    }
  },
  link: (url) => command("openLink", { url }),
};
let continuationRounds = 0,
  autoContinue = false;
function continueAnswer(auto = false) {
  if (running) return;
  if (!activeAllowed()) return openPicker();
  const last = messages.at(-1);
  const tail = last?.role === "assistant" ? last.content.slice(-200) : "";
  continuationRounds = auto === true ? continuationRounds + 1 : 0;
  messages.push({
    role: "user",
    hidden: true,
    content:
      "Tu respuesta anterior se cortó y terminó con este fragmento:\n«" +
      tail +
      "»\nContinúa exactamente desde ahí, sin repetir lo ya escrito. Si estabas dentro de un bloque de código, sigue el código sin abrir un bloque nuevo y ciérralo al terminar.",
  });
  persist();
  startChat();
}
// Joins a continuation onto the answer it extends, so code blocks stay whole.
function mergeContinuation(prev, next) {
  let add = next.replace(/^\s*\n/, "");
  const fences = (prev.match(/^\s*```/gm) || []).length;
  if (fences % 2 === 1) add = add.replace(/^[ \t]*```[^\n]*\n/, "");
  const cut = prev.lastIndexOf("\n"),
    partial = prev.slice(cut + 1),
    newline = add.indexOf("\n"),
    first = newline < 0 ? add : add.slice(0, newline);
  if (partial.trim() && first.trim().startsWith(partial.trim()))
    return prev.slice(0, cut + 1) + partial.match(/^\s*/)[0] + add.trimStart();
  return prev + add;
}
function renderChat(streamOnly = false) {
  const stream = $("messages").querySelector(".streaming");
  if (streamOnly && stream && running && operationKind === "chat") {
    const root = $("messages");
    const follow = prefs.autoFollow !== false && root.scrollHeight - root.scrollTop - root.clientHeight < 100;
    const parts = splitThinking(answer);
    updateThought(stream.previousElementSibling, parts.thinking, parts.open || !parts.answer.trim());
    const body = toolChips(parts.answer);
    if (body !== stream.dataset.raw) {
      stream.dataset.raw = body;
      const view = Md.render(body);
      Md.wire(view, mdHandlers);
      stream.replaceChildren(...view.childNodes);
    }
    if (follow) root.scrollTop = root.scrollHeight;
    return;
  }
  updateWorkspace();
  const root = $("messages"),
    follow = prefs.autoFollow !== false && root.scrollHeight - root.scrollTop - root.clientHeight < 100,
    oldTop = root.scrollTop;
  root.replaceChildren();
  const isWelcome = !messages.length && !answer && operationKind !== "chat" && !chatFailure;
  root.classList.toggle("empty-state", isWelcome);
  window.MiloCat.syncCompanion(isWelcome);
  if (isWelcome) {
    const welcome = el("div", "welcome");
    welcome.append(
      el(
        "h1",
        "",
        chatSection() === "code"
          ? !prefs.privateGreeting && prefs.name
            ? "¿Qué programamos hoy, " + prefs.name + "?"
            : "¿Qué programamos hoy?"
          : !prefs.privateGreeting && prefs.name
            ? "¿En qué te ayudo, " + prefs.name + "?"
            : "¿Qué quieres crear hoy?",
      ),
      el(
        "p",
        "",
        chatSection() === "code"
          ? "Código, depuración y proyectos."
          : "Un lugar para tus ideas.",
      ),
    );
    if (!activeAllowed()) {
      const pick = el("button", "welcome-pick", "Elegir modelo");
      pick.onclick = openPicker;
      welcome.append(pick);
    }
    root.append(welcome);
  } else {
    for (const m of messages) {
      if (m.role === "system" || m.hidden) continue;
      if (m.role === "assistant" && /<\/think>|^\s*<think>/.test(m.content)) {
        const parts = splitThinking(m.content);
        m.thinking = parts.thinking;
        m.content = parts.answer;
      }
      const b = el("div", "bubble " + m.role);
      b.messageRef = m;

      if (m.role === "assistant" && m.thinking)
        b.append(thinkingBlock(m.thinking));
      b.append(
        m.role === "assistant"
          ? messageContent(m.content)
          : el("div", "message-text", m.content),
      );
      if (m.files?.length) {
        const row = el("div", "file-chips");
        for (const f of m.files) row.append(el("span", "chip", f.name));
        b.append(row);
      }
      if (m.image) {
        const photo = el("div", "message-photo");
        const preview = el("img", "");
        preview.src = m.image.thumbnail;
        preview.alt = m.image.name || "Imagen adjunta";
        photo.append(
          preview,
          el(
            "small",
            "",
            m.image.width + " × " + m.image.height + " · imagen enviada",
          ),
        );
        b.prepend(photo);
      }
      if (m.role === "assistant") {
        const actions = el("div", "message-actions");
        const title = m.content.split("\n",1)[0].replace(/[#*`]/g,"").trim().slice(0,60) || "Respuesta";
        b.moreButton = fileButton("more","Opciones de respuesta",() =>
          openFile({name:title,code:m.content,ext:({Word:"docx",Excel:"xlsx",PowerPoint:"pptx",Markdown:"md",HTML:"html",Texto:"txt"})[prefs.exportType] || "pdf"}));
        if (
          m === messages.at(-1) &&
          ["length", "context"].includes(m.finishReason)
        ) {
          const more = el(
            "button",
            "quiet continue-answer",
            m.finishReason === "context" ? "Ampliar contexto" : "Continuar",
          );
          more.disabled = running;
          more.onclick =
            m.finishReason === "context"
              ? () => {
                  openSettings("models");
                  $("contextTokens").focus();
                  toast("Elige un contexto mayor y vuelve a cargar el modelo.");
                }
              : () => continueAnswer();
          actions.append(more);
        }
        if ((opened && fileSha) || m.workspace) {
          const edit = el("button", "quiet to-github", "Llevar a GitHub ↗");
          edit.onclick = () => {
            if (
              m.workspace &&
              (!state.connected ||
                !sameWorkspace(opened, m.workspace) ||
                !fileSha)
            ) {
              openGitHubSetup(m.workspace);
              return toast(
                "Abre el archivo de esta propuesta antes de copiarla al editor.",
              );
            }
            if (m.workspace && fileSha !== m.workspace.sha) {
              openGitHubSetup(m.workspace);
              return toast(
                "La versión del archivo cambió. Vuelve a usar el archivo actualizado en el chat.",
                true,
              );
            }
            const blocks = [
              ...m.content.matchAll(/```[^\n]*\n([\s\S]*?)\n```/g),
            ];
            if (blocks.length > 1)
              return toast(
                "La respuesta contiene varios bloques. Copia al editor solo el archivo que corresponda.",
                true,
              );
            confirmAction(
              "Copiar al editor",
              "La respuesta sustituirá el contenido del editor. Revísalo antes de guardar.",
              () => {
                $("editor").value = blocks.length ? blocks[0][1] : m.content;
                openGitHubSetup();
              },
            );
          };
          actions.append(edit);
        }
        if (actions.childElementCount) b.append(actions);
      }
      root.append(b);
      if (m.githubRequest) root.append(githubGuide());
    }
    if (operationKind === "chat") {
      const b = el("div", "bubble assistant");
      const parts = splitThinking(answer);
      const view = messageContent(parts.answer);
      view.classList.add("streaming");
      view.dataset.raw = toolChips(parts.answer);
      b.append(thinkingBlock(parts.thinking, parts.open || !parts.answer.trim()), view);
      root.append(b);
    }
  }
  if (operationKind === "load") {
    const status = el("div", "model-progress", progressText());
    status.setAttribute("role", "status");
    root.append(status);
  }
  if (chatFailure && !running) {
    const error = el("div", "operation-error");
    error.setAttribute("role", "alert");
    error.append(el("p", "", chatFailure.message));
    const actions = el("div", "message-actions");
    const failed = { ...chatFailure };
    if (
      failed.action === "load" ||
      messages.at(-1)?.role === "user" ||
      messages.at(-1)?.incomplete
    ) {
      const retry = el("button", "quiet retry-operation", "Reintentar");
      retry.onclick = () => {
        if (failed.action === "load") {
          const model = state.models.find((m) => m.id === failed.modelId);
          if (model) beginLoad(model);
          else openPicker();
        } else {
          if (messages.at(-1)?.incomplete) {
            messages.pop();
            persist();
          }
          if (activeAllowed()) startChat();
          else {
            resumeAfterLoad = true;
            loadDefault();
          }
        }
      };
      actions.append(retry);
    }
    const change = el("button", "quiet", "Elegir modelo");
    change.onclick = openPicker;
    actions.append(change);
    error.append(actions);
    root.append(error);
  }
  root.scrollTop = follow ? root.scrollHeight : oldTop;
}
function progressText() {
  if (operationKind === "chat") return operationStatus || "Preparando…";
  const seconds = Math.floor((Date.now() - operationStarted) / 1000);
  return (
    (operationStatus || "Preparando…") + (seconds ? " · " + seconds + " s" : "")
  );
}
function setBusy(value, kind = null) {
  clearInterval(busyTimer);
  running = value;
  operationKind = value ? kind || operationKind : null;
  if (value) operationStopped = false;
  operationStarted = value ? Date.now() : 0;
  operationStatus = value
    ? operationKind === "load"
      ? "Abriendo modelo…"
      : "Procesando mensaje…"
    : "";
  if (value && operationKind !== "chat")
    busyTimer = setInterval(() => {
      if (!answer) renderChat(true);
    }, 1000);
  $("send").disabled = value || imagePreparing || imageFailed;
  $("attach").disabled = value;
  $("newChat").disabled = value;
  $("drawerNewChat").disabled = value;
  $("deleteCurrent").disabled = value;
  $("clearHistory").disabled = value;
  $("removeWorkspace").disabled = value;
  $("askFile").disabled = value;
  $("stop").classList.toggle("hidden", !value);
  $("send").classList.toggle("hidden", value);
  renderHistory();
  updateHeader();
}
function autoSize() {
  $("prompt").style.height = "auto";
  $("prompt").style.height = Math.min(150, $("prompt").scrollHeight) + "px";
}
$("prompt").oninput = autoSize;
$("send").onclick = () => {
  const text = $("prompt").value.trim();
  if ((!text && !attachment && !attachedFiles.length) || running || imagePreparing || imageFailed)
    return;
  const secrets = text.match(githubTokenPattern);
  if (secrets) {
    $("prompt").value = "";
    autoSize();
    openGitHubSetup();
    $("token").value = secrets[0];
    $("token").focus();
    toast(
      "Token preparado en el campo privado. Pulsa Conectar cuenta; no se guardó en el chat.",
    );
    return;
  }
  if (ghWantsRepoList(text) && state.connected) {
    ghAnswerRepoList(text);
    return;
  }
  if (ghWantsRepoList(text) && !state.connected) {
    messages.push({ role: "user", content: text, githubRequest: true });
    persist();
    $("prompt").value = "";
    autoSize();
    renderChat();
    return;
  }
  if (wantsGitHubSetup(text) && (!state.connected || !current.workspace)) {
    messages.push({ role: "user", content: text, githubRequest: true });
    persist();
    $("prompt").value = "";
    autoSize();
    renderChat();
    return;
  }
  // A cold start can resume the conversation's installed model on Send.
  const resume = !window.MiloDesktop && !remoteModel() && !state.active && messages.length && !attachment &&
    state.models.find(m => m.id === current.modelId && modelAllowed(m) && state.installed.includes(m.id));
  if (!resume && !activeAllowed()) {
    openPicker();
    return toast(
      chatSection() === "code"
        ? "Elige un modelo de código para enviar tu mensaje."
        : "Elige un modelo para enviar tu mensaje.",
    );
  }
  const m = state.models.find((m) => m.id === state.active);
  if (attachment && !(window.MiloDesktop && remoteModel()?.vision) && (remoteModel() || !m?.vision))
    return toast("Elige un modelo de visión para interpretar imágenes.", true);
  continuationRounds = 0;
  toolRounds = 0;
  autoContinue = false;
  conversationModel = remoteModel() ? conversationModel : resume?.id || state.active;
  messages.push({
    role: "user",
    content:
      text ||
      (attachment ? "Describe lo que ves en esta imagen." : "Revisa el archivo adjunto."),
    image: attachment || undefined,
    files: takeFiles(),
  });
  persist();
  $("prompt").value = "";
  autoSize();
  if (resume) {
    resumeAfterLoad = true;
    beginLoad(resume);
    return;
  }
  startChat();
};

// Preserve the full transcript. Only send the window retained by the last inference,
// plus an earlier matching exchange when the user refers back to it.
function chatWindow(photo) {
  const history = messages.filter(m => !m.githubRequest);
  const previous = [...history].reverse().find(m => m.role === "assistant" && m.stats)?.stats;
  const latest = history.at(-1);
  const compatible = !remoteModel() && !photo && !current.workspace && previous?.model === state.active &&
    previous?.context === state.activeContext;
  let start = compatible ? previous.start || 0 : 0;
  if (!Number.isInteger(start) || start < 0 || start >= history.length) start = 0;
  if (!photo && !current.workspace) {
    // Avoid serializing an entire imported transcript. The engine does the exact token fit.
    const budget = (remoteModel() ? prefs.context : state.activeContext || prefs.context) * 4;
    let chars = 0;
    for (let i = history.length - 1; i >= start; i--) {
      chars += history[i].content.length + 16;
      for (const f of history[i].files || []) chars += f.text.length;
      if (chars > budget && i < history.length - 2) {
        start = i + 1;
        break;
      }
    }
    while (start && start < history.length - 1 && history[start].role !== "user") start++;
    // Keep the user's actual request alongside the result of a tool call.
    if (history[start]?.hidden)
      while (start && (history[start].hidden || history[start].role !== "user")) start--;
    if (start && latest?.role === "user" && !latest.hidden && !latest.memory) {
      const normalize = t => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const query = normalize(latest.content);
      const words = new Set(query.match(/[a-z0-9_]{4,}/g) || []);
      const first = /\b(primer mensaje|al principio|al inicio|primero que te dije)\b/.test(query);
      let best = -1, score = 0;
      for (let i = 0; i < start; i++) {
        const m = history[i];
        if (m.hidden || m.role !== "user") continue;
        if (first) { best = i; break; }
        const old = new Set(normalize(m.content).match(/[a-z0-9_]{4,}/g) || []);
        let n = 0;
        for (const w of words) if (old.has(w) && !/^(para|como|este|esta|dime|quiero|sobre|puedes|tengo|hace|otra|donde|cuando|antes|recuerdas)$/.test(w)) n++;
        if (n && n >= score) { score = n; best = i; }
      }
      if (best >= 0) {
        const reply = history[best + 1];
        latest.memory = history[best].content.slice(0, 320);
        if (!first && reply?.role === "assistant" && !reply.toolsDone)
          latest.memory += "\nRespuesta anterior: " + reply.content.slice(0, 240);
      }
    }
  }
  current.windowStart = start;
  return history.slice(start);
}

function startChat() {
  if (running) return;
  if (attachment && messages.at(-1)?.role === "user") {
    messages.at(-1).image = attachment;
  }
  chatFailure = null;
  current.failure = null;
  current.pending = true;
  current.requestId = makeId();
  current.requestWorkspace = workspaceReference(current.workspace);
  const activeModel = state.models.find((m) => m.id === state.active);
  const latestPhoto = window.MiloDesktop ? (remoteModel()?.vision && attachment || null) : !remoteModel() && activeModel?.vision
    ? messages
        .slice()
        .reverse()
        .find((m) => m.role === "user" && m.image)?.image
    : null;
  const windowMessages = chatWindow(latestPhoto);
  lastStats = null;
  persist();
  answer = "";
  finishReason = "";
  setBusy(true, "chat");
  renderChat();
  command("chat", {
    server: remoteModel() || undefined,
    requestId: current.requestId,
    sessionId: current.id,
    workspace: current.workspace || undefined,
    imageId: latestPhoto?.id || undefined,
    expectsImage: !!latestPhoto,
    responseStyle: prefs.responseStyle === "detailed" ? "detailed" : "direct",
    thinking: !!prefs.thinking,
    creativity: ["precise", "creative", "custom"].includes(prefs.creativity) ? prefs.creativity : "balanced",
    sampling: prefs.creativity === "custom" ? samplingPrefs() : undefined,
    maxTokens: Number($("responseTokens").value) || 2048,
    messages: [
      {
        role: "system",
        content:
          (chatSection() === "code"
            ? "Modo Code: eres un ingeniero de software senior. Entrega código completo y funcional en bloques con el lenguaje indicado, explica las decisiones en pocas líneas y pregunta solo lo imprescindible. "
            : "") +
          (prefs.instructions || defaultPrefs.instructions) +
          (/\b(pdf|docx?|word|xlsx?|excel|pptx?|powerpoint)\b/i.test(messages.at(-1)?.content || "")
            ? " Para entregar un PDF o Word, escribe el texto del documento en un bloque Markdown delimitado por tres acentos graves con etiqueta pdf o docx. Para Excel usa un bloque xlsx con datos CSV. Para PowerPoint usa un bloque pptx con título en la primera línea de cada diapositiva y separa diapositivas con --- en una línea sola. Milo convierte los formatos al descargar. "
            : "") +
          folderPrompt() +
          ghPrompt(),
      },
      ...windowMessages.map((m) => ({
        role: m.role,
        content: requestContent(m),
        imageId: m.image?.id,
      })),
    ],
  });
}
$("stop").onclick = () => {
  operationStopped = true;
  operationStatus = "Deteniendo…";
  updateHeader();
  renderChat();
  command("stop");
  toast("Deteniendo…");
};
$("attach").onclick = (event) => {
  event.stopPropagation();
  openMenu();
};
$("removeImage").onclick = () => {
  setAttachment(null);
  command("clearImage");
};
function setAttachment(photo) {
  if (photo && photo.sessionId && photo.sessionId !== current.id) photo = null;
  imagePreparing = photo?.status === "loading";
  imageFailed = photo?.status === "error";
  attachment = photo?.status === "ready" ? photo : false;
  $("attachment").classList.toggle("hidden", !photo);
  $("attachmentPreview").classList.toggle("hidden", !attachment);
  if (attachment) $("attachmentPreview").src = attachment.thumbnail;
  else $("attachmentPreview").removeAttribute("src");
  $("attachmentLabel").textContent =
    photo?.status === "error"
      ? photo.error
      : imagePreparing
        ? "Preparando imagen…"
        : attachment
          ? attachment.name +
            " · " +
            attachment.width +
            " × " +
            attachment.height
          : "";
  $("send").disabled = running || imagePreparing || imageFailed;
}

function configurationMatches(model) {
  return (
    state.active === model.id &&
    state.activeContext === contextFor(model) &&
    (!model.vision ||
      (state.activeImageTokens || 256) ===
        (prefs.imageTokens === 512 ? 512 : 256))
  );
}
function contextFor(model) {
  return Math.max(
    model.vision ? 2048 : 512,
    Number($("contextTokens").value) || 1024,
  );
}
function memoryEstimate(model, context = contextFor(model)) {
  const weights =
    model.files.reduce((sum, file) => sum + file.size, 0) / 1073741824;
  const elements = model.kvElementsPerToken * context;
  // K=Q8_0 (34 bytes/32 elements), V=F16; include F16 fallback in the upper bound.
  const lower =
    weights +
    (elements * 1.53125) / 1073741824 +
    (model.vision ? 0.375 : 0.125);
  const upper =
    weights + (elements * 2) / 1073741824 + (model.vision ? 0.75 : 0.375);
  return { lower, upper, context, weights };
}
function assessModel(model, device = state) {
  const estimate = memoryEstimate(model),
    reasons = [];
  const installed = (device.installed || []).includes(model.id);
  const bytes = model.files.reduce((sum, file) => sum + file.size, 0);
  let level = "fit",
    label = "Margen estimado suficiente";
  if (
    !installed &&
    (!Number.isFinite(device.storage) ||
      device.storage * 1073741824 < bytes + 268435456)
  ) {
    level = "storage";
    label = "Espacio insuficiente";
    reasons.push(
      "Se necesitan " +
        ((bytes + 268435456) / 1073741824).toFixed(1) +
        " GiB libres para descargar.",
    );
  } else if (
    !Number.isFinite(device.available) ||
    !Number.isFinite(device.budget)
  ) {
    level = "caution";
    label = "Memoria disponible sin medir";
    reasons.push("No se pudo medir la memoria disponible.");
  } else if (estimate.lower > device.ram) {
    level = "large";
    label = "No recomendado";
    reasons.push(
      "La estimación (" +
        estimate.lower.toFixed(2) +
        "–" +
        estimate.upper.toFixed(2) +
        " GiB) supera los " +
        device.ram.toFixed(1) +
        " GiB de RAM física visible.",
    );
  } else if (
    device.lowMemory ||
    device.pressure ||
    device.budget < estimate.upper
  ) {
    level = "caution";
    label =
      device.budget >= estimate.lower
        ? "Posible con margen ajustado"
        : "Podría necesitar más RAM libre";
    reasons.push(
      "Estimación " +
        estimate.lower.toFixed(2) +
        "–" +
        estimate.upper.toFixed(2) +
        " GiB; disponible ahora " +
        device.available.toFixed(1) +
        " GiB.",
    );
    if (device.budget < estimate.lower)
      reasons.push("Cierra otras apps para liberar memoria antes de probar.");
    if (device.lowMemory || device.pressure)
      reasons.push("Android indica memoria baja o presión de memoria.");
  }
  return {
    recommended: level === "fit",
    level,
    label,
    reasons,
    bytes,
    estimate,
  };
}
// Largest general-purpose model that leaves at least ~55% of physical RAM to Android and
// other apps. Keeping it modest favours speed over raw size on phones.
function recommendedModelId() {
  if (!Number.isFinite(state.ram)) return null;
  let best = null;
  for (const m of modelsForSection()) {
    if (m.kind === "reasoning") continue;
    const a = assessModel(m);
    if (a.level !== "fit" || a.estimate.upper > state.ram * 0.45) continue;
    if (!best || m.parameters > best.parameters) best = m;
  }
  return best ? best.id : null;
}
$("contextTokens").onchange = () => {
  prefs.context = Number($("contextTokens").value);
  savePrefs();
  renderModels();
  renderPicker();
};
function sectionName() {
  return {chat:"Chat", code:"Code", imagine:"Imágenes"}[section];
}
function catalogModels() {
  return section === "imagine" ? state.imageModels || [] : modelsForSection(section);
}
function visibleModels() {
  const query = $("modelSearch").value.trim().toLocaleLowerCase("es");
  return catalogModels().filter(
    (m) =>
      (filter === "all" ||
        (filter === "mobile" && m.parameters >= 2 && m.parameters <= 6) ||
        (filter === "powerful" && m.parameters >= 7) ||
        (filter === "vision" && m.vision) ||
        filter === m.kind ||
        (filter === "installed" && state.installed.includes(m.id))) &&
      (!query ||
        [m.name, m.repo, m.quant, m.description].join(" ")
          .toLocaleLowerCase("es")
          .includes(query)),
  );
}
$("modelSearch").oninput = () => renderModels();
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function toast(text, error = false) {
  $("toast").textContent = text || "Ocurrió un error";
  $("toast").className = error ? "error" : "";
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($("toast").className = "hidden"), 7500);
}
function confirmAction(title, text, fn, label = "Continuar") {
  $("confirmYes").textContent = label;
  $("confirmTitle").textContent = title;
  $("confirmText").textContent = text;
  pending = fn;
  $("confirm").showModal();
}
$("confirmNo").onclick = () => {
  $("confirm").close();
  pending = null;
};
$("confirmYes").onclick = () => {
  $("confirm").close();
  if (pending) pending();
  pending = null;
};

function renderModels() {
  const root = $("models");
  root.replaceChildren();
  const images = section === "imagine";
  const recommendedId = images ? null : recommendedModelId();
  $("catalogTitle").textContent = "Modelos de " + sectionName();
  $("catalogHint").textContent = {
    code: "Programa, revisa proyectos o analiza capturas con Código + fotos.",
    chat: "Conversa, razona y analiza imágenes con los modelos de visión.",
    imagine: "Genera imágenes en tu dispositivo a partir de una descripción.",
  }[section];
  $("modelSearch").placeholder = "Buscar en " + sectionName() + "…";
  $("library").querySelector(".footnote").classList.toggle("hidden",images);
  for (const button of document.querySelectorAll("[data-filter]")) {
    const key = button.dataset.filter;
    const show = ["all","installed"].includes(key) || (!images &&
      (section === "chat" || !["chat","reasoning"].includes(key)));
    button.classList.toggle("hidden", !show);
    button.classList.toggle("selected", key === filter);
    button.setAttribute("aria-pressed",String(key === filter));
    if (key === "vision") button.textContent = section === "code" ? "Código + fotos" : "Visión";
  }
  const visible = visibleModels().sort(
    (x, y) => (y.id === recommendedId) - (x.id === recommendedId),
  );
  $("catalogCount").textContent = catalogModels().length + " modelos";
  $("resultCount").textContent = visible.length + " modelos en esta vista";
  visible.forEach((m) => {
    const assessment = images ? {
      bytes: imgBytes(m), recommended: imgFits(m), label: "Requiere más RAM",
      reasons: ["Se estiman " + m.ramGb + " GiB libres para generar imágenes."],
    } : assessModel(m),
      available = state.installed.includes(m.id);
    const card = el("article", "card" + (m.vision ? " visual" : ""));
    card.dataset.model = m.id;
    const top = el("div", "modeltop"),
      icon = el(
        "div",
        "modelicon",
        m.vision ? "◉" : m.kind === "reasoning" ? "◇" : "⌘",
      ),
      title = el("div");
    const category = {
      image: "GENERACIÓN DE IMÁGENES",
      vision: "IMAGEN + TEXTO",
      code: m.vision ? "CÓDIGO + FOTOS" : "CÓDIGO",
      reasoning: "RAZONAMIENTO",
      chat: "CONVERSACIÓN",
    }[m.kind];
    title.append(
      el("h3", "", m.name),
      el("small", "", images ? category : category + " · " + m.parameters + "B · " + m.quant),
    );
    top.append(icon, title);
    card.append(top);
    if (m.id === recommendedId)
      card.append(
        el("p", "recommended-badge", "★ Recomendado para tu dispositivo"),
      );
    card.append(el("p", "", m.description));
    if (images) {
      card.append(el("p",assessment.recommended ? "muted" : "not-recommended",
        (assessment.bytes / 1e9).toFixed(2) + " GB · " + m.ramGb + " GiB de RAM libre · " +
        m.sizes.join(" / ") + " px" + (assessment.recommended ? "" : " · Requiere más RAM")));
    } else {
      const info = el("details", "model-details");
      info.append(el("summary", "", "Memoria y compatibilidad"));
      const stats = el("div", "stats");
      stats.append(
        el("span", "", (assessment.bytes / 1e9).toFixed(2) + " GB de descarga"),
        el("span", "", assessment.estimate.context + " tokens de contexto"),
        el(
          "span",
          "",
          assessment.estimate.lower.toFixed(2) +
            "–" +
            assessment.estimate.upper.toFixed(2) +
            " GiB estimados",
        ),
      );
      info.append(stats);
      const status = el(
        "div",
        "recommendation" + (!assessment.recommended ? " not-recommended" : ""),
      );
      status.append(el("strong", "", assessment.label));
      if (!assessment.recommended)
        status.append(el("small", "", assessment.reasons.join(" ")));
      else
        status.append(
          el(
            "small",
            "",
            "Estimación de pesos + caché KV + búferes. mmap y la memoria recuperable pueden cambiar el consumo real.",
          ),
        );
      info.append(status);
      card.append(info);
    }
    const actions = el("div", "actions"),
      btn = el(
        "button",
        available ? "secondary" : "primary",
        available
          ? images ? "Usar en Imágenes" : configurationMatches(m)
            ? "En uso ✓"
            : "Cargar modelo"
          : "Descargar ↓",
      );
    btn.onclick = () => {
      if (available) {
        if (images) {
          page("imagine");
          $("imgModel").value = m.id;
          renderImageModel();
          return;
        }
        if (configurationMatches(m)) {
          page("chat");
          return;
        }
        if (running) return;
        const load = () => {
          if (window.MiloDesktop) {
            toast("Abriendo " + m.name + "…");
            command("openCatalog",{id:m.id});
          } else beginLoad(m);
        };
        // RAM estimates are advisory. Loading opens chat directly.
        if (assessModel(m).level === "large")
          confirmAction(
            "Modelo muy grande",
            assessModel(m).reasons.join("\n") +
              "\nPuedes intentar cargarlo; El sistema puede cerrar la app si no hay memoria suficiente.",
            load,
            "Cargar modelo",
          );
        else load();
      } else {
        const warning = assessment.recommended
          ? ""
          : assessment.label + ".\n" + assessment.reasons.join("\n") + "\n\n";
        confirmAction(
          "Descargar " + m.name,
          warning +
            (assessment.bytes / 1e9).toFixed(2) +
            " GB. Se recomienda Wi-Fi. La descarga no garantiza que el dispositivo pueda ejecutar el modelo.",
          () => command("download", { id: m.id }),
        );
      }
    };
    actions.append(btn);
    card.append(actions);
    const used = !images && (state.usage || []).find(
      (u) => u.id === m.id && u.context === contextFor(m),
    );
    if (used) {
      card.append(
        el(
          "p",
          "usage-result",
          "Último chat en este dispositivo · " +
            used.context +
            " de contexto · " +
            used.tokens +
            " tokens · " +
            used.tps.toFixed(1) +
            " tokens/s · PSS máximo muestreado " +
            used.peakPssMiB.toFixed(0) +
            " MiB",
        ),
      );
    }
    const progress = el("div", "hidden");
    progress.id = "progress-" + m.id;
    card.append(progress);
    if (available) {
      const remove = el("button", "quiet", "Eliminar del dispositivo");
      remove.onclick = () => {
        if (running)
          return toast("Espera a que termine la operación del modelo.");
        confirmAction(
          "Eliminar modelo",
          "Se borrarán los archivos descargados de " + m.name + ".",
          () => {
            if (running) return;
            setBusy(true, "delete");
            command("delete", { id: m.id });
          },
        );
      };
      card.append(remove);
    }
    root.append(card);
  });
  for (const data of downloads.values()) drawDownload(data);
  if (!root.children.length)
    root.append(
      el("div", "empty", "No hay modelos que coincidan con estos filtros."),
    );
}

$("connect").onclick = () => {
  const token = $("token").value;
  if (!token.trim()) return toast("Introduce un token de GitHub.", true);
  $("connect").disabled = true;
  $("connection").textContent = "Comprobando la cuenta con GitHub…";
  command("connect", { token });
  $("token").value = "";
};
$("disconnect").onclick = () => command("disconnect");
$("repos").onclick = () => command("repos");
$("repoSelect").onchange = () => {
  const opt = $("repoSelect").selectedOptions[0];
  $("branch").value = opt.dataset.branch || "main";
  fileSha = "";
  opened = null;
  $("editorArea").classList.add("hidden");
  $("directory").replaceChildren();
};
$("read").onclick = () => {
  fileSha = "";
  opened = {
    repo: $("repoSelect").value,
    branch: $("branch").value,
    path: $("filepath").value,
  };
  $("editorArea").classList.add("hidden");
  command("read", opened);
};
function repoSearch(mode) {
  const repo = $("repoSelect").value,
    query = $("repoQuery").value.trim();
  if (!repo) return toast("Elige un repositorio primero.", true);
  if (query.length < 2) return toast("Escribe al menos 2 letras.", true);
  $("directory").replaceChildren(el("small", "composer-note", "Buscando…"));
  command(mode, { repo, branch: $("branch").value || "main", query });
}
$("repoFind").onclick = () => repoSearch("find");
$("repoSearch").onclick = () => repoSearch("search");
$("repoQuery").onkeydown = (e) => {
  if (e.key === "Enter") repoSearch("find");
};
$("save").onclick = () => {
  if (!fileSha || !opened)
    return toast("Abre el archivo antes de guardarlo.", true);
  if (!$("commit").value.trim())
    return toast("Escribe el mensaje del commit.", true);
  const data = {
    ...opened,
    sha: fileSha,
    text: $("editor").value,
    message: $("commit").value,
  };
  confirmAction(
    "Guardar en GitHub",
    data.repo +
      " · " +
      data.branch +
      "\n" +
      data.path +
      "\n\n" +
      data.message +
      "\n\nSe creará un commit con el contenido visible en el editor.",
    () => {
      $("save").disabled = true;
      command("write", data);
    },
  );
};

function applyInference(data) {
  if (data.instanceId) {
    if (nativeInstance === data.instanceId && data.revision < nativeRevision) {
      state.active = latestInference.active;
      state.activeContext = latestInference.activeContext;
      state.inference = latestInference;
      updateHeader();
      return;
    }
    nativeInstance = data.instanceId;
    nativeRevision = data.revision;
  }
  latestInference = data;
  state.active = data.active || "";
  state.activeContext = data.activeContext || 0;
  state.inference = data;
  state.activeImageTokens = data.activeImageTokens || 256;
  $("engineInfo").textContent = data.engine?.cpuFeatures
    ? "CPU · " + data.engine.threads + " hilos · " + data.engine.cpuFeatures
    : "Motor pendiente de carga.";
  if (Object.hasOwn(data, "selectedImage"))
    setAttachment(data.selectedImage?.status ? data.selectedImage : null);
  $("unloadModel").disabled = !state.active || data.busy;
  $("backgroundStatus").textContent = data.backgroundRestricted
    ? "Android está restringiendo el segundo plano. Abre Permisos y batería y elige batería sin restricciones para Milo."
    : state.active
      ? "El modelo se mantiene en segundo plano. Usa la notificación para volver o detener la respuesta."
      : "Al cargar un modelo, la app lo mantiene con una notificación y continúa las respuestas al cambiar de aplicación.";
  const job = data.job || {},
    rejected = data.rejection || {};
  if (
    rejected.id &&
    rejected.id === current.requestId &&
    !handledNativeJobs.has(rejected.id)
  ) {
    handledNativeJobs.add(rejected.id);
    receive("operationError", {
      action: rejected.action,
      message: rejected.message,
    });
    receive("done", false);
  }
  if (recoveringPending) {
    recoveringPending = false;
    if (job.id !== current.requestId || !job.sessionId) {
      current.pending = false;
      chatFailure = current.failure = {
        action: "chat",
        message:
          "La respuesta anterior se interrumpió. Puedes reintentar tu mensaje.",
      };
      persist();
      setBusy(false);
    }
  }
  const target = store.sessions.find((s) => s.id === job.sessionId);
  const conflicting =
    target?.pending && target.requestId && target.requestId !== job.id;
  if (job.action === "imagine") {
    if (typeof imagineJob === "function") imagineJob(job);
  } else if (job.id && !conflicting) {
    if (
      job.status === "running" &&
      !handledNativeJobs.has(job.id) &&
      target?.appliedRequestId !== job.id
    ) {
      if (job.action === "chat" && target) {
        if (current !== target) {
          current = target;
          messages = current.messages;
          conversationModel = current.modelId || state.active;
        }
        current.pending = true;
        current.requestWorkspace = job.workspace || current.requestWorkspace;
        current.requestId = job.id;
        chatFailure = current.failure = null;
        answer = job.answer || "";
      }
      if (job.action === "load") loadingModelId = job.modelId;
      if (!running || operationKind !== job.action) setBusy(true, job.action);
      operationStarted = job.startedAt || Date.now();
      if (job.progress)
        receive("progress", { ...job.progress, action: job.action });
      renderChat(true);
    } else if (!handledNativeJobs.has(job.id)) {
      handledNativeJobs.add(job.id);
      if (
        job.action === "chat" &&
        target &&
        target.appliedRequestId !== job.id
      ) {
        target.requestId = job.id;
        target.requestWorkspace = job.workspace || target.requestWorkspace;
        target.appliedRequestId = job.id;
        const failure = job.error
          ? { action: "chat", message: job.error, modelId: job.modelId }
          : null;
        if (current === target) {
          if (!running || operationKind !== "chat") setBusy(true, "chat");
          answer = job.answer || "";
          chatFailure = failure;
          if (job.metrics) receive("metrics", job.metrics);
          receive("done", job.status === "success");
          if (
            job.status !== "success" &&
            messages.at(-1)?.role === "assistant"
          ) {
            messages.at(-1).incomplete = true;
            persist();
            renderChat();
          }
        } else {
          const parts = splitThinking(job.answer || "");
          if (parts.answer.trim())
            target.messages.push({
              role: "assistant",
              content: Md.clean(parts.answer),
              thinking: parts.thinking || undefined,
              finishReason: job.metrics?.finishReason,
              workspace: target.requestWorkspace,
              incomplete: job.status !== "success",
            });
          target.pending = false;
          target.failure = failure;
          target.updatedAt = Date.now();
          saveConversations();
          renderHistory();
        }
      } else if (job.action === "load") {
        if (
          job.status === "success" &&
          state.active &&
          (operationKind === "load" || loadRequestId === job.id)
        )
          receive("loaded", state.active);
        else if (
          job.status !== "success" &&
          (operationKind === "load" || loadRequestId === job.id)
        ) {
          receive("operationError", {
            action: "load",
            message: job.error || "La carga se interrumpió.",
          });
          receive("done", false);
        }
      } else if (job.action === "delete" && operationKind === "delete") {
        if (job.error) toast(job.error, true);
        setBusy(false);
      }
    }
  }
  if (data.releasing) {
    if (!running) setBusy(true, "unload");
  } else if (!data.busy && operationKind === "unload") setBusy(false);
  updateHeader();
  renderPicker();
  renderChat(true);
}
$("backgroundSettings").onclick = () => command("backgroundSettings");
$("unloadModel").onclick = () => {
  if (running || !state.active) return;
  setBusy(true, "unload");
  command("unload");
};

window.receive = (type, data) => {
  if (connectorEvent(type, data) || ghObserve(type, data)) return;
  switch (type) {
    case "state": {
      const was = state.connected;
      data.imageModels = (data.models || []).filter((m) => m.kind === "image");
      data.models = (data.models || []).filter((m) => m.kind !== "image");
      state = data;
      renderResources(data);
      $("repoArea").classList.toggle("hidden", !data.connected);
      $("connection").textContent = data.connected
        ? "Cuenta configurada" +
          (data.githubLogin ? ": " + data.githubLogin : "") +
          " · token cifrado en este dispositivo"
        : "Sin cuenta conectada. Añade un token para abrir tus repositorios. Se cifra en este dispositivo.";
      $("connect").disabled = false;
      $("disconnect").disabled = !data.connected;
      if (data.connected && !was) command("repos");
      if (!data.connected) {
        $("editorArea").classList.add("hidden");
        $("repoSelect").replaceChildren();
        $("directory").replaceChildren();
        $("editor").value = "";
        fileSha = "";
        opened = null;
      }
      for (const id of state.installed) downloads.delete(id);
      renderModels();
      renderPicker();
      renderDefaultOptions();
      updateHeader();
      const inference = data.inference || initialInference;
      initialInference = null;
      if (inference) applyInference(inference);
      if (typeof data.systemDark === "boolean") {
        nativeSystemDark = data.systemDark;
        if (prefs.mode === "system") applyTheme();
      }
      if (!autoLoadAttempted) {
        autoLoadAttempted = true;
        if (!window.MiloDesktop && prefs.autoLoad && prefModel() && !activeAllowed() && !running)
          loadDefault();
      }
      renderChat();
      break;
    }
    case "inference":
      // A recreated WebView can hear from the service before its model catalog arrives.
      if (state.models.length) applyInference(data);
      else initialInference = data;
      break;
    case "resources":
      state = { ...state, ...data };
      renderResources(state);
      renderModels();
      break;
    case "notice":
      toast(data);
      break;
    case "error":
      toast(data, true);
      $("save").disabled = false;
      break;
    case "githubError":
      $("connect").disabled = false;
      $("save").disabled = false;
      if (data.action === "connect") $("connection").textContent = data.message;
      toast(data.message, true);
      break;
    case "operationError":
      if (data.action === "delete") {
        toast(data.message, true);
        break;
      }
      chatFailure = {
        action: data.action,
        message: data.message,
        modelId: loadingModelId || state.active,
      };
      break;
    case "progress": {
      if (!running || data.action !== operationKind || operationStopped) break;
      const labels = {
        weights:
          "Cargando modelo " + Math.max(0, Math.min(100, data.current)) + "%",
        context: "Preparando contexto…",
        vision: "Cargando visión…",
        image: "Procesando imagen…",
        prompt: "Procesando mensaje…",
        generate: "Generando respuesta…",
      };
      if (operationStatus === labels[data.phase]) break;
      operationStatus = labels[data.phase] || "Preparando…";
      updateHeader();
      if (!answer) renderChat(true);
      break;
    }
    case "metrics":
      lastStats = {
        tps: data.tps,
        model: remoteModel()?.model || state.active,
        context: state.activeContext,
        start: (current.windowStart || 0) + (data.droppedMessages || 0),
        tokens: data.generatedTokens ?? data.tokens,
        promptTokens: data.promptTokens,
        firstTokenMs: data.firstTokenMs,
      };
      finishReason = data.finishReason || "";
      operationStopped = !!data.stopped;
      if (prefs.showStats && !remoteModel()) {
        $("chatHint").classList.remove("hidden");
        $("chatHint").textContent =
          data.context +
          " contexto · " +
          data.tps.toFixed(1) +
          " tokens/s" +
          (data.firstTokenMs
            ? " · primer texto " + (data.firstTokenMs / 1000).toFixed(1) + " s"
            : "") +
          (data.imageProcessed
            ? data.imageReused
              ? " · imagen reutilizada"
              : " · imagen procesada"
            : "");
      }
      break;
    case "loaded":
      conversationModel = data;
      {
        const sec = state.models.find((m) => m.id === data)?.kind === "code" ? "code" : "chat";
        prefs.defaultModels = prefs.defaultModels || { chat: "", code: "" };
        if (!prefs.defaultModels[sec]) {
          prefs.defaultModels[sec] = data;
          if (sec === "chat") prefs.defaultModel = data;
          savePrefs();
        }
      }
      loadingModelId = "";
      chatFailure = null;
      current.failure = null;
      persist();
      setBusy(false);
      renderPicker();
      renderDefaultOptions();
      page("chat");
      toast("Modelo listo.");
      if (resumeAfterLoad && messages.at(-1)?.role === "user") {
        resumeAfterLoad = false;
        startChat();
      }
      break;
    case "answer":
      if (operationKind !== "chat") break;
      answer = data;
      renderChat(true);
      break;
    case "done":
      if (!running) break;
      if (operationKind === "chat") {
        const parts = splitThinking(answer);
        if (parts.answer.trim()) {
          const hidden = messages.at(-1)?.hidden ? messages.at(-1) : null,
            before = hidden ? messages.at(-2) : null;
          if (hidden && !hidden.tool && before?.role === "assistant") {
            messages.pop();
            before.content = mergeContinuation(before.content, parts.answer);
            if (parts.thinking) before.thinking = [before.thinking, parts.thinking].filter(Boolean).join("\n");
            before.finishReason = finishReason;
          } else {
            const nm = {
              role: "assistant",
              content: Md.clean(parts.answer),
              thinking: parts.thinking || undefined,
              finishReason,
              stats: lastStats || undefined,
              workspace: current.requestWorkspace,
            };
            adoptVersions(nm);
            messages.push(nm);
          }
          autoContinue =
            finishReason === "length" &&
            !operationStopped &&
            continuationRounds < 3;
        } else if (!chatFailure) {
          restoreCarry();
          chatFailure = {
            action: "chat",
            message: operationStopped
              ? "Respuesta detenida. Puedes reintentar el mensaje."
              : parts.thinking
                ? "El modelo terminó de razonar sin dar una respuesta. Reintenta en modo directo."
                : "El modelo no devolvió texto. Reintenta el mensaje o vuelve a cargar el modelo.",
          };
        }
        current.pending = false;
        current.failure = chatFailure;
        persist();
        answer = "";
        if (data !== false) {
          setAttachment(null);
        }
      } else if (data === false && !chatFailure) {
        chatFailure = {
          action: "load",
          modelId: loadingModelId,
          message: "No se pudo cargar el modelo. Puedes reintentar la carga.",
        };
      }
      loadingModelId = "";
      setBusy(false);
      renderChat();
      if (autoContinue) {
        autoContinue = false;
        setTimeout(() => continueAnswer(true), 0);
      } else if (data !== false) agentAfterAnswer();
      break;
    case "idle":
      if (running && !["delete", "unload"].includes(operationKind)) break;
      loadingModelId = "";
      setBusy(false);
      break;
    case "attachment":
    case "folder":
    case "fsresult":
      agentEvent(type, data);
      break;
    case "image":
      setAttachment(data && typeof data === "object" ? data : null);
      break;
    case "download":
      if (data.status === 16) downloads.delete(data.id);
      else downloads.set(data.id, data);
      drawDownload(data);
      break;
    case "repos": {
      const select = $("repoSelect"),
        old = select.value;
      select.replaceChildren(el("option", "", "Selecciona un repositorio"));
      select.firstChild.value = "";
      for (const r of data) {
        const opt = el("option", "", r.full_name);
        opt.value = r.full_name;
        opt.dataset.branch = r.default_branch;
        select.append(opt);
      }
      select.value = old;
      break;
    }
    case "found": {
      const root = $("directory");
      root.replaceChildren();
      if (!data.results.length)
        root.append(el("small", "composer-note", "Sin resultados para «" + data.query + "»."));
      for (const f of data.results) {
        const b = el(
          "button",
          "",
          "↳ " + f.path + (f.size ? " · " + Math.max(1, Math.round(f.size / 1024)) + " KB" : ""),
        );
        b.onclick = () => {
          $("filepath").value = f.path;
          $("read").click();
        };
        root.append(b);
      }
      if (data.truncated)
        root.append(
          el(
            "small",
            "composer-note",
            "Resultados parciales: afina la búsqueda para ver más.",
          ),
        );
      break;
    }
    case "file":
      opened = { repo: data.repo, branch: data.branch, path: data.path };
      $("repoSelect").value = data.repo;
      $("branch").value = data.branch;
      $("filepath").value = data.path;
      data = data.result;
      if (Array.isArray(data)) {
        const root = $("directory");
        root.replaceChildren();
        for (const f of data) {
          if (f.type === "note") {
            root.append(el("small", "composer-note", f.name));
            continue;
          }
          const b = el("button", "", (f.type === "dir" ? "▦ " : "↳ ") + f.name);
          b.onclick = () => {
            $("filepath").value = f.path;
            $("read").click();
          };
          root.append(b);
        }
      } else {
        fileSha = data.sha;
        $("editor").value = data.text;
        $("editorArea").classList.remove("hidden");
        $("directory").replaceChildren();
      }
      break;
    case "saved":
      if (
        opened &&
        opened.repo === data.repo &&
        opened.path === data.path &&
        opened.branch === data.branch
      )
        fileSha = data.sha;
      $("save").disabled = false;
      toast("Commit guardado en GitHub.");
      break;
    case "systemTheme":
      nativeSystemDark = data;
      if (prefs.mode === "system") applyTheme();
      break;
  }
};
function drawDownload(data) {
  if (data.id === $("imgModel").value) {
    drawProgress($("imgProgress").firstElementChild, data);
    $("imgDownload").classList.toggle("hidden",data.status !== 16);
  }
  drawProgress($("progress-" + data.id),data);
}
function drawProgress(p,data) {
  if (!p) return;
  const button = p.closest("article")?.querySelector(".actions button");
  if (button) button.disabled = data.status !== 16;
  p.className = data.status === 16 ? "hidden" : "";
  p.replaceChildren();
  if (data.status === 16) return;
  const progress = el("progress");
  progress.max = data.total;
  progress.value = data.bytes;
  p.append(
    el(
      "small",
      "",
      data.status === 8
        ? "Verificando archivo…"
        : Math.min(100, (100 * data.bytes) / data.total).toFixed(0) +
            "% · " +
            data.file,
    ),
    progress,
  );
  const cancel = el("button", "quiet", "Cancelar descarga");
  cancel.onclick = () => {
    downloads.delete(data.id);
    command("cancel", { id: data.id });
    drawDownload({...data,status:16});
    renderModels();
  };
  p.append(cancel);
}

$("askFile").onclick = () => {
  if (running) return toast("Espera a que termine la respuesta actual.");
  if (!opened || !fileSha || !state.connected) return;
  const text = $("editor").value;
  if (text.length > 10000)
    return toast(
      "El archivo es largo. Copia solo el fragmento que necesitas al chat.",
      true,
    );
  current.workspace = {
    ...workspaceReference(opened),
    sha: fileSha,
    text: redactGitHubSecrets(text),
  };
  persist();
  $("prompt").value = "Revisa este archivo y propón las mejoras necesarias.";
  page("chat");
  toast("Archivo preparado en el chat. Añade tu petición y pulsa Enviar.");
};

function renderResources(data) {
  $("deviceTitle").textContent = data.device || "Tu dispositivo";
  $("deviceDetail").textContent =
    "Disponible ahora: " +
    data.available.toFixed(1) +
    " GiB · " +
    data.storage.toFixed(1) +
    " GB de espacio";
  $("ramTotal").textContent = data.ram.toFixed(1) + " GiB";
  $("ramFree").textContent = data.available.toFixed(1) + " GiB";
  $("ramBudget").textContent = data.budget.toFixed(1) + " GiB";
  $("ramReserve").textContent = data.reserve.toFixed(1) + " GiB";
  $("resourceSource").textContent =
    (data.source || "Medición del sistema") +
    " · " +
    (data.lowMemory
      ? "Memoria baja"
      : data.pressure
        ? "Presión de memoria"
        : data.pressureKnown === false
          ? "Presión de memoria no accesible"
          : "Sin presión detectada") +
    (data.pssMiB !== undefined
      ? " · App PSS " + data.pssMiB.toFixed(0) + " MiB"
      : "") +
    ". El margen orientativo no es un límite impuesto por Android ni bloquea la carga de un 7B por una estimación.";
}
$("refreshResources").onclick = () => {
  command("state");
  toast("Actualizando recursos del teléfono…");
};

function rgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
function luminance(c) {
  return c
    .map((v) => {
      v /= 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    })
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
}
function contrast(a, b) {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
let palette = { h: 22, s: 0.48, v: 0.9 };
function syncPalette() {
  const c = rgb(prefs.accent).map((n) => n / 255),
    max = Math.max(...c),
    min = Math.min(...c),
    d = max - min;
  if (d) {
    const h =
      max === c[0]
        ? ((c[1] - c[2]) / d) % 6
        : max === c[1]
          ? (c[2] - c[0]) / d + 2
          : (c[0] - c[1]) / d + 4;
    palette.h = (h * 60 + 360) % 360;
  }
  palette.s = max ? d / max : 0;
  palette.v = max;
  drawPalette();
}
function drawPalette() {
  $("colorPlane").style.setProperty("--hue", palette.h);
  $("colorCursor").style.left = palette.s * 100 + "%";
  $("colorCursor").style.top = (1 - palette.v) * 100 + "%";
  $("colorHue").value = Math.round(palette.h);
  $("colorSaturation").value = Math.round(palette.s * 100);
  $("colorValue").value = Math.round(palette.v * 100);
}
function choosePalette() {
  const { h, s, v } = palette;
  const c = [5, 3, 1].map((n) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  });
  prefs.accent = "#" + c.map((n) => n.toString(16).padStart(2, "0")).join("");
  savePrefs();
  drawPalette();
  applyTheme(false);
}
$("colorPlane").onpointerdown = (event) => {
  event.preventDefault();
  $("colorPlane").setPointerCapture(event.pointerId);
  selectPlane(event);
};
function selectPlane(event) {
  const r = $("colorPlane").getBoundingClientRect();
  palette.s = Math.max(0, Math.min(1, (event.clientX - r.left) / r.width));
  palette.v = 1 - Math.max(0, Math.min(1, (event.clientY - r.top) / r.height));
  choosePalette();
}
$("colorPlane").onpointermove = (event) => {
  if ($("colorPlane").hasPointerCapture(event.pointerId)) selectPlane(event);
};
[
  ["colorHue", "h", 1],
  ["colorSaturation", "s", 100],
  ["colorValue", "v", 100],
].forEach(([id, key, scale]) => {
  $(id).oninput = () => {
    palette[key] = Number($(id).value) / scale;
    choosePalette();
  };
});
function reconnectInference() {
  if (document.visibilityState === "visible") command("inferenceState");
}
window.addEventListener("pageshow", reconnectInference);
window.addEventListener("focus", reconnectInference);
document.addEventListener("visibilitychange", reconnectInference);
function applyTheme(syncColor = true) {
  const light =
    prefs.mode === "light" ||
    (prefs.mode === "system" &&
      !(
        nativeSystemDark ??
        window.matchMedia("(prefers-color-scheme: dark)").matches
      ));
  document.documentElement.dataset.mode = light ? "light" : "dark";
  const c = rgb(prefs.accent),
    background = rgb(light ? "#ebe6dd" : "#2b2926");
  let text = c.slice();
  const target = light ? [0, 0, 0] : [255, 255, 255];
  for (let i = 0; i < 16 && contrast(text, background) < 4.5; i++)
    text = text.map((v, j) => Math.round(v * 0.85 + target[j] * 0.15));
  const style = document.documentElement.style;
  style.setProperty("--accent", prefs.accent);
  style.setProperty("--accent-text", "rgb(" + text.join(",") + ")");
  style.setProperty("--accent-soft", "rgba(" + c.join(",") + ",.12)");
  style.setProperty(
    "--accent-ink",
    contrast(c, [0, 0, 0]) >= contrast(c, [255, 255, 255])
      ? "#000000"
      : "#ffffff",
  );
  $("customAccent").value = prefs.accent;
  if (syncColor) syncPalette();
  document
    .querySelectorAll("[data-accent]")
    .forEach((b) =>
      b.setAttribute(
        "aria-pressed",
        String(b.dataset.accent.toLowerCase() === prefs.accent.toLowerCase()),
      ),
    );
  window.MiloSettings?.appearance(light);
  command("appearance", { light });
}
function updateProfile() {
  const name = prefs.name.trim();
  $("profileName").textContent = name || "Mi perfil";
  $("avatar").textContent = [...(name || "T")][0].toLocaleUpperCase("es");
}
function openSettings(panel) {
  closeDrawer();
  $("displayName").value = prefs.name;
  $("autoLoad").checked = !!prefs.autoLoad;
  $("thinking").checked = !!prefs.thinking;
  $("autoWrite").checked = !!prefs.autoWrite;
  $("showStats").checked = !!prefs.showStats;
  $("instructions").value = prefs.instructions;
  $("creativity").value = prefs.creativity || "balanced";
  $("responseStyle").value =
    prefs.responseStyle === "detailed" ? "detailed" : "direct";
  $("imageTokens").value = String(prefs.imageTokens === 512 ? 512 : 256);
  renderDefaultOptions();
  window.MiloSettings.open(panel);
  if (!$("settings").open) $("settings").showModal();
}
$("profileButton").onclick = () => openSettings();
$("closeSettings").onclick = () => $("settings").close();
$("settings").addEventListener("close", () => $("menuToggle").focus());
$("modelPicker").addEventListener("close", () => $("modelSwitch").focus());
$("displayName").oninput = () => {
  prefs.name = $("displayName").value.trim().slice(0, 40);
  savePrefs();
  updateProfile();
  searchSettings();
  if (!messages.length) renderChat();
};
document.querySelectorAll("[data-accent]").forEach(b => {
  b.style.backgroundColor = b.dataset.accent;
  b.onclick = () => {
    prefs.accent = b.dataset.accent;
    savePrefs();
    applyTheme();
  };
});
$("customAccent").oninput = () => {
  const color = $("customAccent").value;
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    prefs.accent = color;
    savePrefs();
    applyTheme();
  }
};
$("customAccent").onblur = () => { $("customAccent").value = prefs.accent; };
$("defaultModel").onchange = () => {
  prefs.defaultModel = $("defaultModel").value;
  prefs.defaultModels = { ...prefs.defaultModels, chat: prefs.defaultModel };
  savePrefs();
};
$("defaultModelCode").onchange = () => {
  prefs.defaultModels = {
    ...prefs.defaultModels,
    code: $("defaultModelCode").value,
  };
  savePrefs();
};
$("autoLoad").onchange = () => {
  prefs.autoLoad = $("autoLoad").checked;
  savePrefs();
};
$("thinking").onchange = () => {
  prefs.thinking = $("thinking").checked;
  savePrefs();
};
$("autoWrite").onchange = () => {
  prefs.autoWrite = $("autoWrite").checked;
  savePrefs();
};
$("responseTokens").onchange = () => {
  prefs.response = Number($("responseTokens").value);
  savePrefs();
};
$("creativity").onchange = () => {
  prefs.creativity = $("creativity").value;
  savePrefs();
};
$("responseStyle").onchange = () => {
  prefs.responseStyle = $("responseStyle").value;
  savePrefs();
};
$("imageTokens").onchange = () => {
  prefs.imageTokens = Number($("imageTokens").value);
  savePrefs();
};
$("instructions").oninput = () => {
  prefs.instructions = $("instructions").value.slice(0, 4000);
  savePrefs();
};
$("showStats").onchange = () => {
  prefs.showStats = $("showStats").checked;
  renderChat();
  savePrefs();
  if (!prefs.showStats) {
    $("chatHint").textContent = "";
    $("chatHint").classList.add("hidden");
  }
};
$("deleteCurrent").onclick = () => {
  if (running) return;
  confirmAction(
    "Eliminar conversación",
    "Se eliminará «" + current.title + "» de este teléfono.",
    () => {
      command("forgetChat", {sessionId: current.id});
      store.sessions = store.sessions.filter((s) => s.id !== current.id);
      current = store.sessions.find(inSection) || blankSession();
      if (!store.sessions.includes(current)) store.sessions.push(current);
      messages = current.messages;
      conversationModel = current.modelId || "";
      answer = "";
      chatFailure = current.failure || null;
      saveConversations();
      renderHistory();
      page("chat");
    },
  );
};
$("clearHistory").onclick = () => {
  if (running) return;
  confirmAction(
    "Eliminar todo el historial",
    "Se borrarán las conversaciones de este teléfono. Tus modelos y la conexión con GitHub se conservarán.",
    () => {
      current = blankSession();
      store.sessions = [current];
      command("clearImages");
      messages = current.messages;
      conversationModel = "";
      answer = "";
      chatFailure = null;
      saveConversations();
      renderHistory();
      page("chat");
    },
  );
};
document.querySelectorAll("[data-filter]").forEach(
  (b) =>
    (b.onclick = () => {
      filter = b.dataset.filter;

      renderModels();
    }),
);
window
  .matchMedia("(prefers-color-scheme: dark)")
  .addEventListener("change", () => {
    if (prefs.mode === "system" && nativeSystemDark === null) applyTheme();
  });
applyTheme();
updateProfile();
renderHistory();
renderChat();
if (recoveringPending) {
  setBusy(true, "chat");
  operationStatus = "Recuperando respuesta…";
  renderChat();
}
renderModels();
renderPicker();
page("chat");
saveConversations();
renderChips();
command("folderStatus");
