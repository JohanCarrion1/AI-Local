"use strict";
// Generación de imágenes local (stable-diffusion.cpp). Depende de app.js.
const IMG_BASE = location.origin + "/gen/";
const IMG_KEY = "auren.gallery";
let imgBusy = false,
  imgJobId = "",
  imgLast = null,
  imgHandled = new Set();

function imgModels() {
  return state.imageModels || [];
}
function imgModel() {
  return imgModels().find((m) => m.id === $("imgModel").value);
}
function imgBytes(m) {
  return m.files.reduce((sum, f) => sum + f.size, 0);
}
function imgFits(m) {
  const budget = Number.isFinite(state.budget) ? state.budget : state.ram * 0.6;
  return !m.ramGb || !Number.isFinite(budget) || m.ramGb <= budget;
}
function readGallery() {
  try {
    const list = JSON.parse(localStorage.getItem(IMG_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function writeGallery(list) {
  try {
    localStorage.setItem(IMG_KEY, JSON.stringify(list.slice(0, 60)));
  } catch {}
}

function renderImagine() {
  const select = $("imgModel"),
    models = imgModels(),
    previous = select.value;
  select.replaceChildren();
  if (!models.length) {
    select.append(el("option", "", "Sin modelos de imágenes en el catálogo"));
    select.disabled = true;
    $("imgGo").disabled = true;
    $("imgDownloadBox").classList.add("hidden");
    $("imgModelInfo").textContent =
      "Todavía no hay modelos de imágenes verificados en esta versión.";
    return;
  }
  select.disabled = false;
  for (const m of models) {
    const opt = el(
      "option",
      "",
      m.name +
        " · " +
        (imgBytes(m) / 1073741824).toFixed(1) +
        " GB" +
        (imgFits(m) ? "" : " · requiere más RAM"),
    );
    opt.value = m.id;
    select.append(opt);
  }
  if (models.some((m) => m.id === previous)) select.value = previous;
  else
    select.value = (
      models.find((m) => imgFits(m) && state.installed.includes(m.id)) ||
      models.find(imgFits) ||
      models[0]
    ).id;
  renderImageModel();
}

function renderImageModel() {
  const m = imgModel();
  if (!m) return;
  const installed = state.installed.includes(m.id),
    sizes = m.sizes || [512];
  $("imgSize").replaceChildren(
    ...sizes.map((s) => {
      const o = el("option", "", s + " × " + s);
      o.value = s;
      return o;
    }),
  );
  $("imgSize").value = m.defaultSize || sizes[0];
  $("imgSteps").value = m.steps || 4;
  $("imgModelInfo").textContent =
    (m.description || "") +
    " Necesita ~" +
    (m.ramGb || "?") +
    " GB de RAM libre." +
    (imgFits(m)
      ? ""
      : " Tu teléfono tiene menos memoria: puede cerrarse la app.");
  $("imgDownloadBox").classList.toggle("hidden", installed);
  $("imgDownload").classList.toggle("hidden", downloads.has(m.id));
  const box = $("imgProgress"),
    inner = el("div");
  inner.id = "progress-" + m.id;
  box.replaceChildren(inner);
  const d = downloads.get(m.id);
  if (d) drawDownload(d);
  $("imgGo").disabled = !installed || imgBusy;
}

function setImgBusy(on, text = "") {
  imgBusy = on;
  $("imgStatus").classList.toggle("hidden", !on && !text);
  $("imgStatus").textContent = text;
  $("imgBar").classList.toggle("hidden", !on);
  const m = imgModel();
  $("imgGo").disabled = on || !m || !state.installed.includes(m.id);
}

function startImagine(seed) {
  const m = imgModel(),
    prompt = $("imgPrompt").value.trim();
  if (!m) return;
  if (!prompt) return toast("Escribe qué quieres ver.", true);
  if (running) return toast("Espera a que termine la respuesta actual.");
  const go = () => {
    imgJobId = makeId();
    imgLast = {
      prompt,
      model: m.name,
      seed: seed ?? ($("imgSeed").value === "" ? null : Number($("imgSeed").value)),
    };
    $("imgResult").classList.add("hidden");
    $("imgBar").removeAttribute("value");
    setImgBusy(true, "Preparando…");
    command("imagine", {
      id: m.id,
      prompt,
      negative: m.negative || "",
      steps: Number($("imgSteps").value) || m.steps || 4,
      size: Number($("imgSize").value) || 512,
      cfg: m.cfg ?? 1,
      seed: imgLast.seed,
      requestId: imgJobId,
      sessionId: "imagine",
    });
  };
  if (!imgFits(m))
    confirmAction(
      "Poca memoria",
      "Este modelo necesita más RAM de la que parece tener tu teléfono. La app podría cerrarse. ¿Intentar de todos modos?",
      go,
      "Intentar",
    );
  else go();
}

function imagineJob(job) {
  if (job.id !== imgJobId) return;
  if (job.status === "running") {
    const p = job.progress || {},
      total = p.total || 0;
    if (!imgBusy) setImgBusy(true);
    $("imgStatus").classList.remove("hidden");
    $("imgStatus").textContent =
      (p.phase || "Preparando") + (total ? " · " + p.current + "/" + total : "…");
    if (total) {
      $("imgBar").max = total;
      $("imgBar").value = p.current;
    }
    return;
  }
  if (imgHandled.has(job.id)) return;
  imgHandled.add(job.id);
  if (job.status === "success" && job.answer) {
    setImgBusy(false);
    showImage(job.answer);
    const list = readGallery();
    list.unshift({
      file: job.answer,
      prompt: imgLast?.prompt || "",
      model: imgLast?.model || "",
      seed: job.seed,
      at: Date.now(),
    });
    writeGallery(list);
    renderGallery();
    renderHistory();
  } else {
    setImgBusy(false);
    toast(job.error || "La generación se interrumpió.", true);
  }
}

function showImage(file) {
  $("imgOut").src = IMG_BASE + file;
  $("imgOut").dataset.file = file;
  $("imgResult").classList.remove("hidden");
}

function renderGallery() {
  const list = readGallery(),
    root = $("imgGallery");
  root.replaceChildren();
  $("imgCount").textContent = list.length ? list.length + " imágenes" : "";
  for (const item of list) {
    const img = el("img");
    img.loading = "lazy";
    img.alt = item.prompt;
    img.src = IMG_BASE + item.file;
    img.onclick = () => {
      showImage(item.file);
      $("imgPrompt").value = item.prompt;
      imgLast = { prompt: item.prompt, model: item.model, seed: item.seed };
      $("imgResult").scrollIntoView({ block: "center" });
    };
    img.onerror = () => {
      writeGallery(readGallery().filter((x) => x.file !== item.file));
      img.remove();
    };
    root.append(img);
  }
}

$("imgModel").onchange = renderImageModel;
$("imgGo").onclick = () => startImagine();
$("imgAgain").onclick = () => startImagine(Math.floor(Math.random() * 2147483647));
$("imgSave").onclick = () => {
  const name = $("imgOut").dataset.file;
  if (name) command("saveImage", { name });
};
$("imgDownload").onclick = () => {
  const m = imgModel();
  if (!m) return;
  confirmAction(
    "Descargar " + m.name,
    "Son " + (imgBytes(m) / 1073741824).toFixed(1) + " GB. Usa Wi‑Fi si puedes.",
    () => {
      command("download", { id: m.id });
      $("imgDownload").classList.add("hidden");
    },
    "Descargar",
  );
};

// Re-render when state or downloads change, and when the page opens.
const imgPage = page;
page = function (id) {
  imgPage(id);
  if (id === "imagine") {
    renderImagine();
    renderGallery();
  }
  renderHistory();
};

// En la sección Imágenes el historial del menú es la galería de imágenes.
const chatRenderHistory = renderHistory;
renderHistory = function () {
  if (section !== "imagine") return chatRenderHistory();
  const root = $("chatHistory"),
    query = $("historySearch").value.trim().toLocaleLowerCase("es");
  root.replaceChildren();
  const items = readGallery().filter((g) =>
    (g.prompt || "").toLocaleLowerCase("es").includes(query),
  );
  for (const item of items) {
    const b = el("button", "history-item");
    b.append(el("span", "history-icon", "▣"), el("span", "", item.prompt || "Imagen"));
    b.onclick = () => {
      closeDrawer();
      showImage(item.file);
      $("imgPrompt").value = item.prompt || "";
      imgLast = { prompt: item.prompt, model: item.model, seed: item.seed };
    };
    root.append(b);
  }
  if (!items.length)
    root.append(el("small", "history-empty", "Aún no hay imágenes."));
};
$("historySearch").oninput = () => renderHistory();
function newImageSession() {
  $("imgPrompt").value = "";
  $("imgSeed").value = "";
  $("imgResult").classList.add("hidden");
  closeDrawer();
  page("imagine");
}
for (const id of ["newChat", "drawerNewChat"]) {
  const chatNew = $(id).onclick;
  $(id).onclick = (e) => (section === "imagine" ? newImageSession() : chatNew(e));
}
const imgReceive = window.receive;
window.receive = (type, data) => {
  imgReceive(type, data);
  if (currentPage !== "imagine") return;
  if (type === "state" || type === "resources") renderImagine();
  if (type === "download") {
    const m = imgModel();
    if (m && data.id === m.id) {
      if (data.status === 16) renderImagine();
      else $("imgDownload").classList.add("hidden");
    }
  }
};
renderGallery();
