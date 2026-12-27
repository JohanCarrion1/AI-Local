/* GitHub real desde el chat. El modelo pide acciones con bloques ```auren-gh-…```
   y Milo las ejecuta contra la API de GitHub (con Internet). Nada se inventa:
   cada resultado vuelve al modelo tal como lo devolvió GitHub. Los cambios
   (commit, rama, pull request) siempre piden confirmación. */
"use strict";
let ghRepoCache = [],
  ghWait = null,
  ghRepoAsked = false;
const ghShas = new Map();
const GH_READ_LIMIT = 14000;

/* Solo se añade al mensaje del sistema cuando la conversación trata de GitHub: así los chats normales
   no gastan tokens (un 4B tarda ~10 s por cada 100 tokens de entrada) y la caché del prefijo se conserva. */
function ghRelevant() {
  if (!state.connected) return false;
  const recent = messages.slice(-8);
  if (recent.some((m) => /auren-gh-|^### gh-/m.test(m.content || ""))) return true;
  const last = [...messages].reverse().find((m) => m.role === "user" && !m.hidden);
  const t = (last?.content || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/git ?hub|repo|commit|pull request|\bpr\b|\brama\b|branch|\bpush\b|\bsube\b|\bsubir\b/.test(t)) return true;
  return ghRepoCache.some((r) => {
    const short = r.full_name.split("/")[1].toLowerCase();
    return short.length >= 4 && t.includes(short);
  });
}
function ghPrompt() {
  if (!ghRelevant()) return "";
  const names = ghRepoCache
    .slice(0, 25)
    .map((r) => r.full_name)
    .join(", ");
  return (
    "\n\nGITHUB conectado" +
    (state.githubLogin ? " (" + state.githubLogin + ")" : "") +
    ". Herramientas REALES con Internet; nunca inventes repos, archivos ni resultados. Escribe un bloque ```auren-gh-ACCIÓN argumentos``` y detente (el resultado llega después). Acciones: branches/commits/issues/pulls/runs/workflows repo @rama | dispatch repo archivo.yml @rama | repos | list repo . @rama (raíz) | list repo ruta @rama | read repo ruta | find repo nombre | search repo texto | branch repo nueva @base | write repo ruta @rama -- mensaje de commit (en las líneas siguientes, el archivo COMPLETO) | pr repo @origen @destino -- título. @rama es opcional. Para un commit con varios archivos usa varios bloques gh-write juntos. Lee antes de modificar; el usuario confirma cada commit." +
    (names ? "\nRepos: " + names + "." : "")
  );
}

/* ---------- puente con el código nativo ---------- */
function ghCall(action, payload) {
  return new Promise((resolve) => {
    if (ghWait) return resolve({ ok: false, error: "Hay otra acción de GitHub en curso." });
    const timer = setTimeout(() => {
      ghWait = null;
      resolve({ ok: false, error: "GitHub no respondió. Revisa tu conexión a Internet." });
    }, 120000);
    ghWait = {
      action,
      resolve: (r) => {
        clearTimeout(timer);
        ghWait = null;
        resolve(r);
      },
    };
    command(action, payload);
  });
}
/* Se llama desde receive(): devuelve true si el evento era la respuesta de una herramienta. */
function ghObserve(type, data) {
  if (type === "state") {
    if (data && data.connected && !ghRepoCache.length && !ghRepoAsked) {
      ghRepoAsked = true;
      setTimeout(() => command("repos"), 0);
    }
    if (data && !data.connected) {
      ghRepoCache = [];
      ghRepoAsked = false;
    }
  }
  if (type === "repos" && Array.isArray(data)) ghRepoCache = data;
  if (!ghWait) return false;
  const a = ghWait.action;
  if (type === "githubError" && data && data.action === a) {
    ghWait.resolve({ ok: false, error: data.message });
    return true;
  }
  const answers = {
    repos: ["repos"],
    file: ["read"],
    found: ["find", "search"],
    saved: ["write"],
    ghbranch: ["branch"],
    ghpr: ["pr"],
  };
  if ((answers[type] || []).includes(a)) {
    ghWait.resolve({ ok: true, data });
    return true;
  }
  return false;
}

/* ---------- formato de resultados ---------- */
const kb = (n) => (n ? " · " + Math.max(1, Math.round(n / 1024)) + " KB" : "");
function ghRepoLines(list) {
  return list
    .slice(0, 100)
    .map((r) => "- " + r.full_name + " · rama " + (r.default_branch || "main") + (r.private ? " · privado" : ""))
    .join("\n");
}
function ghDefaultBranch(repo) {
  return ghRepoCache.find((r) => r.full_name === repo)?.default_branch || "main";
}
function ghParse(op) {
  const [left, ...rest] = String(op.path || "").split(/\s+--\s+/);
  const toks = left.trim().split(/\s+/).filter(Boolean);
  return {
    repo: toks[0] && toks[0] !== "." ? toks[0] : "",
    args: toks.slice(1).filter((t) => !t.startsWith("@")),
    branches: toks.filter((t) => t.startsWith("@")).map((t) => t.slice(1)),
    message: rest.join(" -- ").trim(),
  };
}
function ghApprove(title, lines, preview) {
  return new Promise((resolve) => {
    const sheet = el("div", "tool-sheet");
    sheet.append(el("strong", "", title), el("code", "tool-path", lines.join("\n")));
    if (preview)
      sheet.append(el("pre", "tool-preview", preview));
    const row = el("div", "tool-row");
    const done = (v) => {
      sheet.remove();
      resolve(v);
    };
    const no = el("button", "quiet", "Rechazar");
    const yes = el("button", "primary", "Confirmar y subir");
    no.onclick = () => done(false);
    yes.onclick = () => done(true);
    row.append(no, yes);
    sheet.append(row);
    document.body.append(sheet);
  });
}

/* ---------- ejecución ---------- */
async function runGitHubTool(op) {
  if (!state.connected)
    return "ERROR: GitHub no está conectado. Pide al usuario que conecte su cuenta en Ajustes (perfil → GitHub).";
  const p = ghParse(op);
  const need = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };
  try {
    switch (op.op) {
      case "gh-runs": case "gh-branches": case "gh-issues": case "gh-pulls":
      case "gh-commits": case "gh-workflows": case "gh-dispatch": {
        const action=op.op.slice(3), branch=p.branches[0]||ghDefaultBranch(p.repo);
        if(action==="dispatch" && !(await ghApprove("Ejecutar GitHub Actions",[p.repo,branch,p.args[0]]))) return "Cancelado.";
        const result=await deskCall(action,{repo:p.repo,branch,workflow:p.args[0]});
        return result.message || result.rows.map(r=>r.title+" "+r.url).join("\n").slice(0,4500) || "Sin resultados";
      }
      case "gh-repos": {
        const r = await ghCall("repos");
        if (!r.ok) return "ERROR: " + r.error;
        return r.data.length ? r.data.length + " repositorios:\n" + ghRepoLines(r.data) + (r.data.length > 100 ? "\n[solo los 100 más recientes]" : "") : "La cuenta no tiene repositorios accesibles con este token.";
      }
      case "gh-list":
      case "gh-read": {
        need(p.repo, "Indica propietario/repo.");
        let branch = p.branches[0] || ghDefaultBranch(p.repo);
        // A bare default branch in a list request means the root. Use ./main for a folder.
        const root = op.op === "gh-list" && !p.branches.length && p.args.length === 1 &&
          p.args[0] === branch;
        const path = (root ? "" : p.args[0] || "").replace(/^\.\/?$/, "").replace(/^\/+/, "");
        let r = await ghCall("read", { repo: p.repo, branch, path }),
          note = "";
        const dflt = ghDefaultBranch(p.repo);
        if (!r.ok && /no encontr/i.test(r.error) && p.branches[0] && p.branches[0] !== dflt && ghRepoCache.some((x) => x.full_name === p.repo)) {
          r = await ghCall("read", { repo: p.repo, branch: dflt, path });
          note = "(No se encontró la ruta en «" + branch + "». Consulté «" + dflt + "».)\n";
          branch = dflt;
        }
        if (!r.ok) return "ERROR al consultar " + p.repo + "@" + branch + ":/" + path +
          ". " + r.error + " No concluyas que el repositorio no existe. Verifica la ruta y la rama.";
        const res = r.data.result;
        if (Array.isArray(res))
          return (
            note + p.repo + "@" + branch + ":/" + path + "\n" +
            res
              .map((f) => (f.type === "note" ? "[" + f.name + "]" : (f.type === "dir" ? "carpeta  " : "archivo  ") + f.name + (f.type === "dir" ? "/" : kb(f.size))))
              .join("\n")
          );
        if (op.op === "gh-list") return "«" + path + "» es un archivo" + kb(res.size) + ". Usa gh-read para leerlo.";
        ghShas.set(p.repo + "|" + branch + "|" + path, res.sha);
        const text = res.text || "";
        return (
          p.repo + "@" + branch + ":" + path + "\n````\n" +
          text.slice(0, GH_READ_LIMIT) + "\n````" +
          (text.length > GH_READ_LIMIT ? "\n[recortado: " + text.length + " caracteres en total]" : "")
        );
      }
      case "gh-find":
      case "gh-search": {
        need(p.repo, "Indica propietario/repo.");
        const query = p.args.join(" ");
        need(query.length >= 2, "Escribe al menos 2 letras para buscar.");
        const branch = p.branches[0] || ghDefaultBranch(p.repo);
        const r = await ghCall(op.op === "gh-find" ? "find" : "search", { repo: p.repo, branch, query });
        if (!r.ok) return "ERROR: " + r.error;
        const list = r.data.results;
        return list.length
          ? list.length + " resultados en " + p.repo + ":\n" + list.map((f) => "- " + f.path + kb(f.size)).join("\n") + (r.data.truncated ? "\n[resultados parciales]" : "")
          : "Sin resultados para «" + query + "».";
      }
      case "gh-write": {
        need(p.repo, "Indica propietario/repo.");
        const path = (p.args[0] || "").replace(/^\/+/, "");
        need(path, "Indica la ruta del archivo.");
        const branch = p.branches[0] || ghDefaultBranch(p.repo);
        const message = p.message || "Cambios desde Milo";
        if (
          !(await ghApprove(
            "Milo quiere subir un commit a GitHub",
            [p.repo + " · rama " + branch, path + " · " + new TextEncoder().encode(op.content || "").length + " B", "«" + message + "»"],
            op.content,
          ))
        )
          return "El usuario rechazó subir el commit.";
        const key = p.repo + "|" + branch + "|" + path;
        let sha = ghShas.get(key) || "";
        if (!sha) {
          const cur = await ghCall("read", { repo: p.repo, branch, path });
          if (cur.ok) {
            need(!Array.isArray(cur.data.result), "«" + path + "» es una carpeta.");
            sha = cur.data.result.sha;
          } else need(/no encontr/i.test(cur.error), cur.error);
        }
        const r = await ghCall("write", { repo: p.repo, branch, path, sha, text: op.content || "", message });
        if (!r.ok) return "ERROR: " + r.error;
        ghShas.set(key, r.data.sha);
        toast("Commit subido a " + p.repo + " (" + branch + ").");
        return "Commit subido correctamente a " + p.repo + "@" + branch + ": " + path + (r.data.url ? "\n" + r.data.url : "");
      }
      case "gh-branch": {
        need(p.repo, "Indica propietario/repo.");
        const name = p.args[0];
        need(name, "Indica el nombre de la rama nueva.");
        const from = p.branches[0] || ghDefaultBranch(p.repo);
        if (!(await ghApprove("Milo quiere crear una rama", [p.repo, name + "  (desde " + from + ")"])))
          return "El usuario rechazó crear la rama.";
        const r = await ghCall("branch", { repo: p.repo, name, from });
        if (!r.ok) return "ERROR: " + r.error;
        toast("Rama creada: " + name);
        return "Rama «" + name + "» creada en " + p.repo + " desde " + from + ".";
      }
      case "gh-pr": {
        need(p.repo, "Indica propietario/repo.");
        const head = p.branches[0],
          base = p.branches[1] || ghDefaultBranch(p.repo);
        need(head, "Indica la rama de origen con @rama.");
        const title = p.message || "Cambios desde Milo";
        if (!(await ghApprove("Milo quiere abrir un pull request", [p.repo, head + " → " + base, "«" + title + "»"], op.content)))
          return "El usuario rechazó abrir el pull request.";
        const r = await ghCall("pr", { repo: p.repo, head, base, title, body: op.content || "" });
        if (!r.ok) return "ERROR: " + r.error;
        toast("Pull request #" + r.data.number + " abierto.");
        return "Pull request #" + r.data.number + " abierto: " + r.data.url;
      }
    }
  } catch (e) {
    return "ERROR: " + e.message;
  }
  return "ERROR: acción desconocida.";
}

/* ---------- atajo: «lista mis repositorios» se responde con datos reales, sin depender del modelo ---------- */
function ghWantsRepoList(text) {
  const t = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return (
    t.length < 90 &&
    /\brepo(sitorio)?s\b/.test(t) &&
    /\b(list\w*|muestr\w*|ensen\w*|dime|cuales|ver|revis\w*|chec\w*|mis)\b/.test(t) &&
    !/\b(como|explica\w*|crea\w*|nuevo|borra\w*|elimina\w*|sube|subir)\b/.test(t)
  );
}
async function ghAnswerRepoList(text) {
  const sid = current.id;
  messages.push({ role: "user", content: text });
  persist();
  $("prompt").value = "";
  autoSize();
  renderChat();
  toast("Consultando GitHub…");
  const out = await runGitHubTool({ op: "gh-repos", path: "", content: "" });
  if (current.id !== sid) return;
  const ok = !out.startsWith("ERROR");
  messages.push({
    role: "assistant",
    content: ok
      ? "Estos son tus repositorios en GitHub" + (state.githubLogin ? " (cuenta **" + state.githubLogin + "**)" : "") + ":\n\n" + out.replace(/^\d+ repositorios:\n/, "") + "\n\nDime con cuál quieres trabajar: puedo ver carpetas, leer y buscar archivos, modificar código y subir los cambios como commit."
      : "No pude consultar GitHub: " + out.replace(/^ERROR: /, ""),
  });
  persist();
  renderChat();
}
