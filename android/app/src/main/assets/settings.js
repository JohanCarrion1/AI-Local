"use strict";

const settingsNav = $("settingsNav");
let activeSettingsPanel;
const groups = [
  ["profile"],
  ["appearance","reading","codeStyle","personal","mascot"],
  ["models","server","providers","engine","github","resources"],
  ["studio","keyboard","voice","notifications","data"],
];
const symbols = {
  appearance:"M12 3a9 9 0 1 0 0 18c4 0-2-6 3-6h2c7 0 4-12-5-12Zm-5 9h.2M9 8h.2M14 7h.2M17 10h.2",
  reading:"M3 4h7l2 2 2-2h7v15h-7l-2 2-2-2H3ZM12 6v15",
  codeStyle:"m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18",
  personal:"M3 7h6m4 0h8M3 17h10m4 0h4M9 4v6h4V4Zm4 10v6h4v-6Z",
  mascot:"M5 12C3 9 3 6 4 4l5 3h6l5-3c1 2 1 5-1 8 2 6-2 9-7 9s-9-3-7-9Zm4 0v1m6-1v1m-4 3h2",
  models:"m12 2 10 5-10 5L2 7Zm-10 10 10 5 10-5M2 17l10 5 10-5",
  resources:"M5 5h14v14H5ZM9 9h6v6H9ZM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3",
  keyboard:"M2 5h20v14H2Zm4 4h.1m4 0h.1m4 0h.1m4 0h.1M7 15h10",
  voice:"M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0Zm-4 6a7 7 0 0 0 14 0m-7 7v4",
  notifications:"M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3Zm5 10q2 3 4 0",
  data:"M12 2 3 6v5q0 7 9 11 9-4 9-11V6Zm-4 9 3 3 5-5",
  server:"M3 3h18v7H3zm0 11h18v7H3zM7 6.5h1M7 17.5h1",
  github:"M6 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 14a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm12-14a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 8v8m0-2c0-4 12 1 12-6",
  providers:"M7 18a5 5 0 1 1 .9-9.9A6 6 0 0 1 19 10a4 4 0 0 1-1 8Z",
  engine:"M4 4h16v16H4ZM8 8h8v8H8ZM12 1v3m0 16v3M1 12h3m16 0h3",
  studio:"M2 4h20v13H2Zm10 13v4m-5 0h10M8 4v13",
};
function settingIcon(path) {
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  const line=document.createElementNS(svg.namespaceURI,"path");
  line.setAttribute("d",path);
  svg.append(line);
  return svg;
}

const panelById = id => document.querySelector('[data-settings-panel="'+id+'"]');
const settingsPanels = groups.flat().map(panelById).filter(panel =>
  panel && (window.MiloDesktop ? !panel.hasAttribute("data-android-only") : !panel.hasAttribute("data-desktop-only")) &&
  (!panel.hasAttribute("data-electron-only") || window.MiloElectron) &&
  (!panel.hasAttribute("data-winforms-only") || !window.MiloElectron));
const wideSettings = matchMedia("(min-width: 760px)");
function showSettingsPanel(id) {
  const panel = settingsPanels.find(p => p.dataset.settingsPanel === id);
  activeSettingsPanel = panel?.dataset.settingsPanel;
  $("settings").classList.toggle("at-index", !panel);
  $("settingsTitle").textContent = panel?.dataset.label || "Configuración";
  for (const item of document.querySelectorAll("[data-settings-panel]")) item.hidden = item !== panel;
  for (const button of settingsNav.querySelectorAll("button"))
    button.setAttribute("aria-current", button.dataset.target === activeSettingsPanel ? "page" : "false");
  $("settingsContent").scrollTop = 0;
  if (id === "data") renderArchivedChats();
  if (panel && $("settings").open) $("settingsContent").focus({preventScroll:true});
}
function settingsBack() {
  if (!activeSettingsPanel || wideSettings.matches) return false;
  showSettingsPanel();
  searchSettings();
  return true;
}
$("settingsBack").onclick = settingsBack;
$("settings").addEventListener("cancel", e => { if (settingsBack()) e.preventDefault(); });
$("settings").addEventListener("close", () => {
  if (window.MiloDesktop) command("settingsLayout",{open:false});
});

function normalizeSettingsText(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
function searchSettings() {
  const words = normalizeSettingsText($("settingsSearch").value.trim()).split(/\s+/);
  settingsNav.replaceChildren();
  for (const ids of groups) {
    const group = el("div","settings-card");
    for (const panel of settingsPanels) {
      const id=panel.dataset.settingsPanel;
      if (!ids.includes(id)) continue;
      const content = normalizeSettingsText(panel.dataset.label + " " + panel.textContent +
        (id === "profile" ? " cuenta "+prefs.name : ""));
      if (!words.every(word=>content.includes(word))) continue;
      const button = el("button");
      button.type = "button";
      button.dataset.target = id;
      button.setAttribute("aria-current", id === activeSettingsPanel ? "page" : "false");
      if (id === "profile") {
        const account = el("span","settings-account");
        account.append(el("strong","",prefs.name || "Mi perfil"),
          el("small","",state.githubLogin ? "@"+state.githubLogin+" · GitHub" : "Perfil local de Milo"));
        button.append(el("span","avatar",$("avatar").textContent),account);
      } else button.append(settingIcon(symbols[id]),el("span","",panel.dataset.label));
      button.append(settingIcon("m9 6 6 6-6 6"));
      button.onclick = () => showSettingsPanel(id);
      group.append(button);
    }
    if (group.childElementCount) settingsNav.append(group);
  }
  $("settingsNoResults").hidden = !!settingsNav.childElementCount;
}
$("settingsSearch").oninput = searchSettings;
$("settingsSearch").onkeydown = event => {
  if (event.key === "Enter") settingsNav.querySelector("button")?.click();
};

function syncVisualSettings(light) {
  const documentRoot = document.documentElement;
  const style = documentRoot.style;
  const validColor = value => /^#[0-9a-f]{6}$/i.test(value) ? value : "";
  const bg = validColor(prefs.visualBackground);
  const inkColor = validColor(prefs.visualText);
  const defaultBg = light ? "#f6f3ed" : "#1a1816";
  const defaultInk = light ? "#302c27" : "#f4f0e8";
  const effectiveBg = bg || defaultBg;
  let effectiveInk = inkColor || defaultInk;
  if ((bg || inkColor) && contrast(rgb(effectiveBg), rgb(effectiveInk)) < 4.5) {
    effectiveInk = contrast(rgb(effectiveBg), [0,0,0]) >= contrast(rgb(effectiveBg), [255,255,255])
      ? "#000000" : "#ffffff";
  }
  if (bg) style.setProperty("--bg", effectiveBg);
  else style.removeProperty("--bg");
  if (bg || inkColor) style.setProperty("--ink", effectiveInk);
  else style.removeProperty("--ink");
  $("visualBackground").value = effectiveBg;
  $("visualText").value = effectiveInk;
  const high = prefs.contrastMode === "on" ||
    (prefs.contrastMode !== "off" && contrastPreference.matches);
  documentRoot.dataset.highContrast = String(high);
  const scale = [100,112,125].includes(Number(prefs.chatTextScale)) ? Number(prefs.chatTextScale) : 100;
  style.setProperty("--chat-text-scale", scale / 100);
  for (const choice of document.querySelectorAll("[data-theme-choice]"))
    choice.setAttribute("aria-pressed", String(prefs.mode === choice.dataset.themeChoice));
}

const contrastPreference = matchMedia("(prefers-contrast: more)");
contrastPreference.addEventListener("change", () => applyTheme());
for (const button of document.querySelectorAll("[data-theme-choice]")) {
  button.onclick = () => {
    prefs.mode = button.dataset.themeChoice;
    savePrefs();
    applyTheme();
  };
}

function bindPreference(id, saveValue, apply) {
  $(id).onchange = () => {
    prefs[id] = saveValue($(id));
    savePrefs();
    apply?.();
  };
}

bindPreference("contrastMode", element => element.value, applyTheme);
bindPreference("chatTextScale", element => Number(element.value), applyTheme);
for (const id of ["visualBackground", "visualText"]) {
  $(id).onchange = () => {
    const old = prefs[id];
    prefs[id] = $(id).value;
    if (id === "visualText" && contrast(rgb($("visualBackground").value), rgb($("visualText").value)) < 4.5) {
      prefs[id] = old;
      applyTheme();
      toast("El fondo y el texto necesitan más contraste. Prueba otro color.", true);
      return;
    }
    savePrefs();
    applyTheme();
  };
}
$("resetVisualColors").onclick = () => {
  delete prefs.visualBackground;
  delete prefs.visualText;
  savePrefs();
  applyTheme();
};

function applyMascotPreferences() {
  const visible = prefs.showMascot !== false;
  document.documentElement.dataset.mascot = visible ? "on" : "off";
  $("animateMascot").disabled = !visible;
  if (visible !== ($("showMascot").checked)) $("showMascot").checked = visible;
  window.MiloCat.setMotionEnabled(prefs.animateMascot !== false);
}
bindPreference("showMascot", element => element.checked, applyMascotPreferences);
bindPreference("animateMascot", element => element.checked, applyMascotPreferences);
bindPreference("enterToSend", element => element.checked);
$("prompt").addEventListener("keydown", event => {
  if (prefs.enterToSend && event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (!event.repeat) $("send").click();
  }
});

bindPreference("speechRate", element => Number(element.value));
$("speakLast").onclick = () => {
  const response = [...messages].reverse().find(message => message.role === "assistant" && !message.hidden);
  if (!response) return toast("Este chat todavía no tiene una respuesta para leer.");
  speakResponse(response);
};
function speakResponse(response) {
  const rendered = Md.render(response.content);
  rendered.querySelectorAll(prefs.readCode ? ".md-codehead" : ".md-codeblock").forEach(n => n.remove());
  const text = rendered.textContent.trim();
  if (!text) return toast("No hay texto para leer.");
  command("speakText", { text, rate: prefs.speechRate || 1 });
};
$("stopSpeaking").onclick = () => command("stopSpeaking");
$("notificationSettings").onclick = () => command("notificationSettings");

function renderArchivedChats() {
  const list = $("archivedChats");
  const archived = store.sessions.filter(session => session.archived)
    .sort((a,b) => b.updatedAt - a.updatedAt);
  list.replaceChildren();
  if (!archived.length) list.append(el("small", "muted", "No hay chats archivados."));
  for (const session of archived) {
    const row = el("div", "visual-setting");
    const restore = el("button", "quiet", "Restaurar");
    restore.onclick = () => {
      delete session.archived;
      saveConversations();
      renderHistory();
      renderArchivedChats();
      toast("Conversación restaurada.");
    };
    row.append(el("span", "", session.title), restore);
    list.append(row);
  }
  $("archiveCurrent").disabled = running || !messages.length;
}

$("archiveCurrent").onclick = () => {
  if (running || !messages.length) return;
  current.archived = true;
  const next = store.sessions.filter(inSection).sort((a,b) => b.updatedAt - a.updatedAt)[0];
  if (next) switchSession(next.id);
  else newConversation();
  toast("Conversación archivada.");
};

function prepareSettingsPanel(id) {
  $("settingsSearch").value = "";
  searchSettings();
  $("contrastMode").value = prefs.contrastMode || "system";
  $("chatTextScale").value = String(prefs.chatTextScale || 100);
  $("showMascot").checked = prefs.showMascot !== false;
  $("animateMascot").checked = prefs.animateMascot !== false;
  $("enterToSend").checked = Boolean(prefs.enterToSend);
  $("speechRate").value = String(prefs.speechRate || 1);
  if (window.MiloDesktop) command("settingsLayout",{open:true});
  showSettingsPanel(id || (wideSettings.matches || window.MiloDesktop ? "profile" : null));
  document.querySelector(".settings-index").scrollTop=0;
}

// A choice's first value is its default. Revalidate stored values on every launch.
const preferences = [
  ["reading","chatFont","Tipo de letra",["Sistema","Serif","Monoespaciada"]],
  ["reading","lineSpace","Interlineado",["Normal","Compacto","Amplio"]],
  ["reading","bubbleSpace","Espacio entre mensajes",["Normal","Reducido","Amplio"]],
  ["reading","userSide","Mis mensajes",["Derecha","Izquierda"]],
  ["reading","chatWidth","Ancho en pantallas grandes",["Normal","Estrecho","Amplio"]],
  ["reading","historyOrder","Orden de conversaciones",["Recientes","Alfabético","Más antiguas"]],
  ["reading","autoFollow","Seguir la respuesta mientras se escribe",true],
  ["codeStyle","codeSize","Letra del código",["Normal","Pequeña","Grande","Muy grande"]],
  ["codeStyle","tabWidth","Ancho de tabulación",["8","2","4"]],
  ["codeStyle","wrapCode","Ajustar líneas largas al ancho",false],
  ["codeStyle","highlightCode","Colorear la sintaxis",true],
  ["codeStyle","exportType","Formato de la respuesta completa",["PDF","Word","Excel","PowerPoint","Markdown","HTML","Texto"]],
  ["personal","privateGreeting","Ocultar mi nombre en la bienvenida",false],
  ["keyboard","checkSpelling","Corrección ortográfica",true],
  ["keyboard","capitalize","Mayúscula inicial automática",true],
  ["voice","readCode","Leer también los bloques de código",true],
  ["studio","editorFont","Fuente del editor",["Consolas","Cascadia Mono","Courier New"]],
  ["studio","editorSize","Tamaño del editor",["11","10","12","14","16","18"]],
  ["studio","editorWrap","Ajustar líneas en el editor",false],
  ["studio","editorTabs","Insertar tabulaciones con Tab",true],
  ["studio","showTree","Mostrar explorador de archivos",true],
  ["studio","showConsole","Mostrar consola",true],
  ["studio","consoleWrap","Ajustar líneas en la consola",true],
  ["studio","studioTheme","Tema del editor",["Grafito","Claro","Medianoche"]],
  ["studio","studioWidth","Distribución del espacio",["Equilibrada","Más editor","Más chat"]],
];
function setupOptions() {
  for (const [panel,key,label,choices] of preferences) {
    if (panel === "studio" && !window.MiloDesktop) continue;
    const select = Array.isArray(choices);
    const row = el("label",select ? "visual-setting option-row" : "switch-row option-row");
    const field = el(select ? "select" : "input");
    field.id=key;
    if (select) {
      for (const text of choices) field.add(new Option(text,text));
      if (!choices.includes(prefs[key])) prefs[key]=choices[0];
      field.value=prefs[key];
    } else {
      field.type="checkbox";
      if (typeof prefs[key]!=="boolean") prefs[key]=choices;
      field.checked=prefs[key];
    }
    row.append(el("span","",label),field);
    panelById(panel).append(row);
    bindPreference(key, node => select ? node.value : node.checked, () => {
      applyOptions(panel==="studio");
      if (panel==="reading") renderHistory();
      if (key==="privateGreeting" && !messages.length) renderChat();
    });
  }
  applyOptions(true);
}
function applyOptions(studio) {
  const root=document.documentElement;
  const style=root.style;
  style.setProperty("--reading-font",({"Sistema":"var(--font)",Serif:"Georgia,serif",Monoespaciada:"monospace"})[prefs.chatFont]);
  style.setProperty("--leading",({Normal:"1.7",Compacto:"1.4",Amplio:"2"})[prefs.lineSpace]);
  style.setProperty("--bubble-gap",({Normal:"28px",Reducido:"12px",Amplio:"44px"})[prefs.bubbleSpace]);
  style.setProperty("--reading-width",({Normal:"860px",Estrecho:"680px",Amplio:"1150px"})[prefs.chatWidth]);
  style.setProperty("--code-size",({Normal:"12.5px",Pequeña:"11px",Grande:"15px","Muy grande":"18px"})[prefs.codeSize]);
  style.setProperty("--code-tab",prefs.tabWidth);
  root.classList.toggle("align-left",prefs.userSide==="Izquierda");
  root.classList.toggle("wrap-code",prefs.wrapCode);
  root.classList.toggle("plain-code",!prefs.highlightCode);
  $("prompt").spellcheck=prefs.checkSpelling;
  $("prompt").setAttribute("autocapitalize",prefs.capitalize ? "sentences" : "off");
  if (studio && window.MiloDesktop)
    command("studioOptions",Object.fromEntries(preferences.filter(r=>r[0]==="studio").map(([,key])=>[key,prefs[key]])));
}

setupOptions();
window.MiloSettings = { back:settingsBack, appearance: syncVisualSettings, open: prepareSettingsPanel };
syncVisualSettings(document.documentElement.dataset.mode === "light");
applyMascotPreferences();
