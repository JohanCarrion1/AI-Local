"use strict";

const settingsPanels = [...document.querySelectorAll("[data-settings-panel]")]
  .filter(panel => !window.MiloDesktop || !panel.hasAttribute("data-android-only"));
const settingsNav = $("settingsNav");
let activeSettingsPanel;

function showSettingsPanel(id) {
  activeSettingsPanel = id;
  for (const panel of document.querySelectorAll("[data-settings-panel]"))
    panel.hidden = panel.dataset.settingsPanel !== id;
  for (const button of settingsNav.children)
    button.setAttribute("aria-current", button.dataset.target === id ? "page" : "false");
  $("settingsContent").scrollTop = 0;
  if (id === "data") renderArchivedChats();
}

function normalizeSettingsText(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function searchSettings() {
  const words = normalizeSettingsText($("settingsSearch").value.trim()).split(/\s+/);
  const matches = settingsPanels.filter(panel => {
    const content = normalizeSettingsText(panel.dataset.label + " " + panel.textContent);
    return words.every(word => content.includes(word));
  });
  $("settingsNoResults").hidden = matches.length > 0;
  settingsNav.replaceChildren(...matches.map(panel => {
    const button = el("button", "", panel.dataset.label);
    const id = panel.dataset.settingsPanel;
    button.type = "button";
    button.dataset.target = id;
    button.setAttribute("aria-current", id === activeSettingsPanel ? "page" : "false");
    button.onclick = () => showSettingsPanel(id);
    return button;
  }));
}

$("settingsSearch").oninput = searchSettings;
$("settingsSearch").onkeydown = event => {
  if (event.key === "Enter") settingsNav.firstElementChild?.click();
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
  const text = Md.render(response.content).textContent.trim();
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
  showSettingsPanel(id);
}

window.MiloSettings = { appearance: syncVisualSettings, open: prepareSettingsPanel };
syncVisualSettings(document.documentElement.dataset.mode === "light");
applyMascotPreferences();
