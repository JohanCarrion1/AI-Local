/* Edit / regenerate with conversation branches, per-answer stats, custom sampling, chat import/export.
   Loaded after agent.js; shares app.js globals. */
let lastStats = null;
let carry = null;

const VERSION_KEYS = ["content", "feedback", "memory", "files", "image", "thinking", "stats", "finishReason", "workspace"];
function snap(m, i) {
  const s = { tail: messages.slice(i + 1) };
  for (const k of VERSION_KEYS) s[k] = m[k];
  return s;
}
function saveLive(m, i) {
  if (m.versions && m.versions[m.vi]) m.versions[m.vi] = snap(m, i);
}
function ensureVersions(m, i) {
  if (!m.versions) {
    m.versions = [snap(m, i)];
    m.vi = 0;
  } else saveLive(m, i);
}
function switchVersion(m, i, to) {
  if (running || !m.versions?.[to]) return;
  saveLive(m, i);
  const v = m.versions[to];
  for (const k of VERSION_KEYS) {
    if (v[k] === undefined) delete m[k];
    else m[k] = v[k];
  }
  messages.splice(i + 1, messages.length, ...(v.tail || []));
  m.vi = to;
  chatFailure = null;
  current.failure = null;
  persist();
  renderChat();
}
function resend() {
  continuationRounds = 0;
  toolRounds = 0;
  autoContinue = false;
  chatFailure = null;
  current.failure = null;
  conversationModel = state.active || conversationModel;
  persist();
  if (activeAllowed()) startChat();
  else {
    resumeAfterLoad = true;
    loadDefault();
  }
}
function editMessage(m, i, bubble) {
  if (running) return toast("Espera a que termine la respuesta.", true);
  const box = bubble.querySelector(".message-text");
  const ta = el("textarea", "edit-box");
  ta.value = m.content;
  ta.rows = Math.min(10, Math.max(3, m.content.split("\n").length + 1));
  const row = el("div", "message-actions");
  const cancel = el("button", "quiet", "Cancelar");
  const save = el("button", "primary", "Guardar y regenerar");
  cancel.onclick = () => renderChat();
  save.onclick = () => {
    const text = ta.value.trim();
    if (!text) return;
    ensureVersions(m, i);
    messages.splice(i + 1);
    m.content = text;
    delete m.memory;
    m.versions.push(snap(m, i));
    m.vi = m.versions.length - 1;
    resend();
  };
  box.replaceWith(ta);
  bubble.querySelector(".msg-tools")?.remove();
  bubble.append(row);
  row.append(cancel, save);
  ta.focus();
}
function regenerate(m, i) {
  if (running) return toast("Espera a que termine la respuesta.", true);
  ensureVersions(m, i);
  carry = { versions: m.versions, old: m.vi, index: i };
  messages.splice(i);
  resend();
}
// Called by app.js when the answer is stored (or fails) so the previous versions follow the new one.
function adoptVersions(nm) {
  if (!carry) return;
  carry.versions.push({});
  nm.versions = carry.versions;
  nm.vi = carry.versions.length - 1;
  carry = null;
}
function restoreCarry() {
  if (!carry) return;
  const v = carry.versions[carry.old];
  const m = { role: "assistant", versions: carry.versions, vi: carry.old };
  for (const k of VERSION_KEYS) if (v[k] !== undefined) m[k] = v[k];
  messages.push(m, ...(v.tail || []));
  carry = null;
}

function statsLine(s) {
  if (!s) return "";
  const parts = [];
  if (s.tps) parts.push(s.tps.toFixed(1) + " tokens/s");
  if (s.tokens) parts.push(s.tokens + " tokens");
  if (s.firstTokenMs) parts.push("primer texto " + (s.firstTokenMs / 1000).toFixed(1) + " s");
  if (s.promptTokens) parts.push("prompt " + s.promptTokens);
  return parts.join(" · ");
}
function messageDialog(label, type) {
  const dialog = el("dialog", "message-dialog " + type);
  dialog.setAttribute("aria-label", label);
  dialog.onclose = () => dialog.remove();
  dialog.onpointerdown = event => {
    if (event.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
    }
  };
  document.body.append(dialog);
  return dialog;
}
function selectMessage(text) {
  const dialog = messageDialog("Seleccionar texto", "text-selection");
  const area = el("textarea", "edit-box");
  area.readOnly = true;
  area.value = text;
  area.setAttribute("aria-label", "Texto del mensaje");
  area.rows = 9;
  dialog.append(el("h3", "", "Seleccionar texto"), area,
    fileButton("back", "Volver al chat", () => dialog.close()),
    fileButton("copy", "Copiar selección", () => {
      const selection = text.slice(area.selectionStart, area.selectionEnd);
      if (selection) mdHandlers.copy(selection);
      else toast("Selecciona el texto que quieras copiar.");
    }));
  dialog.showModal();
  area.select();
}
function bindUserMenu(b, m, i) {
  let timer;
  const cancel = () => clearTimeout(timer);
  const valid = () => messages[i] === m && b.isConnected && !b.querySelector("textarea");
  function show() {
    cancel();
    if (!valid() || document.querySelector("dialog[open]")) return;
    const menu = messageDialog("Opciones del mensaje", "user-menu");
    function item(icon, label, run) {
      const button = fileButton(icon, label, () => {
        menu.close();
        menu.remove();
        if (valid()) run();
      });
      button.append(label);
      menu.append(button);
    }
    item("copy", "Copiar", () => mdHandlers.copy(m.content));
    item("edit", "Editar", () => editMessage(m, i, b));
    item("select", "Seleccionar texto", () => selectMessage(m.content));
    item("trash", "Borrar", () => {
      if (running) return toast("Espera a que termine la respuesta.");
      confirmAction("Borrar mensaje", "Se borrará este mensaje con sus versiones. Se conservarán las respuestas.", () => {
        if (running || messages[i] !== m) return;
        messages.splice(i, 1);
        current.hadUserMessage = true;
        messages.forEach((msg, index) => {
          delete msg.memory;
          if (index < i) saveLive(msg, index);
        });
        command("forgetChat", {sessionId: current.id});
        current.failure = chatFailure = null;
        persist();
        renderChat();
      }, "Borrar");
    });
    const r = b.getBoundingClientRect();
    menu.showModal();
    const {width, height} = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(r.right-width, innerWidth-width-8)) + "px";
    menu.style.top = Math.max(8, Math.min(r.bottom+4+height < innerHeight ? r.bottom+4 : r.top-height-4, innerHeight-height-8)) + "px";
  }
  b.tabIndex = 0;
  b.setAttribute("aria-haspopup", "dialog");
  b.oncontextmenu = e => {
    if (e.target.closest("textarea,button")) return;
    e.preventDefault();
    show();
  };
  b.onkeydown = e => {
    if (e.target === b && (["Enter"," ","ContextMenu"].includes(e.key) || (e.shiftKey && e.key === "F10"))) {
      e.preventDefault();
      show();
    }
  };
  // Android synthesizes a click on release, potentially over a newly opened menu item.
  b.addEventListener("touchend", event => {
    if (event.cancelable && document.querySelector(".user-menu[open]")) event.preventDefault();
  }, {passive:false});
  b.onpointerdown = e => {
    cancel();
    if (!e.isPrimary || e.button || e.target.closest("button,textarea")) return;
    timer = setTimeout(show, 460);
    b.onpointermove = move => {
      if (Math.hypot(move.clientX-e.clientX, move.clientY-e.clientY) > 10) cancel();
    };
  };
  b.onpointercancel = b.onpointerleave = b.onpointerup = cancel;
}
async function shareResponse(text) {
  if (!window.MiloDesktop) return command("shareText", {text});
  if (navigator.share) {
    try { await navigator.share({text}); return; }
    catch (error) { if (error.name === "AbortError") return; }
  }
  const dialog = messageDialog("Compartir respuesta", "share-text");
  const email = el("button", "primary", "Crear correo");
  email.onclick = () => { command("draftEmail", {text}); dialog.close(); };
  dialog.append(el("h3", "", "Compartir respuesta"), email,
    fileButton("copy", "Copiar", () => mdHandlers.copy(text)),
    fileButton("back", "Volver al chat", () => dialog.close()));
  dialog.showModal();
}
function responseTools(m, i, b) {
  const row = el("div", "response-tools");
  const up = fileButton("like", "Me gusta", () => vote(1));
  const down = fileButton("like", "No me gusta", () => vote(-1));
  down.classList.add("dislike");
  function refresh() {
    up.setAttribute("aria-pressed", String(m.feedback === 1));
    down.setAttribute("aria-pressed", String(m.feedback === -1));
  }
  function vote(value) {
    m.feedback = m.feedback === value ? 0 : value;
    refresh();
    saveLive(m, i);
    saveConversations();
  }
  refresh();
  const again = fileButton("retry", "Regenerar", () => regenerate(m, i));
  again.disabled = running;
  again.classList.add("regenerate");
  row.append(fileButton("copy", "Copiar respuesta", () => mdHandlers.copy(m.content)),
    fileButton("speaker", "Leer en voz alta", () => speakResponse(m)),
    up, down, fileButton("share", "Compartir", () => shareResponse(m.content)),
    b.moreButton, again);
  return row;
}
function decorate() {
  document.querySelectorAll("#messages .bubble").forEach((b) => {
    const m = b.messageRef;
    if (!m || b.dataset.bound) return;
    b.dataset.bound = "1";
    const i = messages.indexOf(m);
    if (i < 0) return;
    const tools = el("div", "msg-tools");
    if (m.versions?.length > 1) {
      const nav = el("span", "version-nav");
      const prev = el("button", "quiet", "‹");
      const next = el("button", "quiet", "›");
      prev.setAttribute("aria-label", "Versión anterior");
      next.setAttribute("aria-label", "Versión siguiente");
      prev.disabled = m.vi <= 0 || running;
      next.disabled = m.vi >= m.versions.length - 1 || running;
      prev.onclick = () => switchVersion(m, i, m.vi - 1);
      next.onclick = () => switchVersion(m, i, m.vi + 1);
      nav.append(prev, el("span", "", m.vi + 1 + " / " + m.versions.length), next);
      tools.append(nav);
    }
    if (m.role === "user") {
      bindUserMenu(b, m, i);
      if (!tools.childElementCount) return;
    } else {
      tools.append(responseTools(m, i, b));
      const line = prefs.showStats && statsLine(m.stats);
      if (line) tools.append(el("small", "stats-line", line));
    }
    b.append(tools);
  });
}
const baseRenderChat = renderChat;
renderChat = function (...args) {
  baseRenderChat(...args);
  decorate();
};

/* ---------- sampling ---------- */
const SAMPLING_DEFAULT = { temp: 0.7, topK: 40, topP: 0.9, minP: 0, repeat: 1.05 };
function samplingPrefs() {
  const s = { ...SAMPLING_DEFAULT, ...(prefs.sampling || {}) };
  s.temp = Math.min(2, Math.max(0, +s.temp || 0));
  s.topK = Math.min(200, Math.max(1, Math.round(+s.topK) || 40));
  s.topP = Math.min(1, Math.max(0.05, +s.topP || 0.9));
  s.minP = Math.min(0.5, Math.max(0, +s.minP || 0));
  s.repeat = Math.min(2, Math.max(1, +s.repeat || 1));
  return s;
}
function syncSamplingBox() {
  const custom = $("creativity").value === "custom";
  $("samplingBox").classList.toggle("hidden", !custom);
  const s = samplingPrefs();
  for (const [k, id] of [["temp", "sTemp"], ["topK", "sTopK"], ["topP", "sTopP"], ["minP", "sMinP"], ["repeat", "sRepeat"]])
    $(id).value = s[k];
}
for (const [k, id] of [["temp", "sTemp"], ["topK", "sTopK"], ["topP", "sTopP"], ["minP", "sMinP"], ["repeat", "sRepeat"]])
  $(id).onchange = () => {
    prefs.sampling = { ...(prefs.sampling || {}), [k]: Number($(id).value) };
    prefs.sampling = samplingPrefs();
    savePrefs();
    syncSamplingBox();
  };
$("creativity").addEventListener("change", syncSamplingBox);
const baseOpenSettings = openSettings;
openSettings = function (...a) {
  baseOpenSettings(...a);
  syncSamplingBox();
};

/* ---------- chats import / export ---------- */
$("exportChats").onclick = () =>
  command("export", {
    format: "raw",
    content: JSON.stringify({ app: "Milo", version: 1, sessions: store.sessions }, null, 1),
    title: "auren-chats.json",
    mime: "application/json",
  });
$("importChats").onclick = () => command("attachFile", { purpose: "import", limit: 4000000 });
function importChats(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (_) {
    return toast("Ese archivo no es una copia de chats válida.", true);
  }
  const sessions = (Array.isArray(data) ? data : data?.sessions || []).filter(
    (s) => s && Array.isArray(s.messages),
  );
  let added = 0;
  for (const s of sessions) {
    const msgs = s.messages.filter((m) => m && typeof m.content === "string" && ["user", "assistant", "system"].includes(m.role));
    if (!msgs.length || store.sessions.some((x) => x.id === s.id)) continue;
    store.sessions.push({ ...s, id: s.id || makeId(), messages: msgs, pending: false, failure: null });
    added++;
  }
  saveConversations();
  renderHistory();
  toast(added ? added + " chat(s) importado(s)." : "No había chats nuevos para importar.");
}
