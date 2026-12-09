/* Safe Markdown renderer + syntax highlighter. Builds DOM nodes only; model output is never
   assigned to innerHTML. Exposes window.Md. */
(() => {
  window.__errors = [];
  window.addEventListener("error", (e) => window.__errors.push(e.message + " @" + String(e.filename).split("/").pop() + ":" + e.lineno));
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  // Control tokens some chat templates leak at the start/end of a turn.
  const SPECIAL =
    /<\|[^|>\n]{1,40}\|>|<\/?s>|<\/?(?:start_of_turn|end_of_turn)>|<(?:start|end)_of_turn>(?:model|user)?|\[\/?INST\]|<<\/?SYS>>|<\/?think>/gi;
  function clean(text) {
    return String(text || "")
      .replace(SPECIAL, "")
      .replace(/^\s*(?:assistant|model)\s*:?\s*\n/i, "")
      .replace(/^\n+/, "")
      .replace(/[ \t]+$/gm, (m, off, all) => (off + m.length === all.length ? "" : m))
      .replace(/\s+$/, "");
  }

  /* ---------------- syntax highlighting ---------------- */
  const words = (s) => new Set(s.split(/\s+/));
  const C_LIKE =
    "if else for while do switch case break continue return new class interface enum extends implements import package static final void public private protected abstract try catch finally throw throws this super null true false var let const function async await yield typeof instanceof in of default export from as struct union typedef sizeof namespace using template typename virtual override operator goto fn mut pub impl trait use mod match loop where self crate type func go defer chan select range map nil int long short char float double bool boolean string byte unsigned signed val fun object when is data sealed lateinit companion init readonly delete void with";
  const LANGS = {
    js: { kw: words(C_LIKE), c: "//[^\\n]*|/\\*[\\s\\S]*?(?:\\*/|$)", s: "`(?:\\\\[\\s\\S]|[^`\\\\])*(?:`|$)|\"(?:\\\\.|[^\"\\\\\\n])*\"?|'(?:\\\\.|[^'\\\\\\n])*'?" },
    py: {
      kw: words(
        "def class return if elif else for while in not and or is import from as with try except finally raise pass break continue lambda yield global nonlocal None True False async await self print del assert",
      ),
      c: "#[^\\n]*",
      s: "(?:[rbfRBF]{0,2})(?:\"\"\"[\\s\\S]*?(?:\"\"\"|$)|'''[\\s\\S]*?(?:'''|$)|\"(?:\\\\.|[^\"\\\\\\n])*\"?|'(?:\\\\.|[^'\\\\\\n])*'?)",
    },
    sh: {
      kw: words(
        "if then else elif fi for while do done case esac function in return exit export local echo cd sudo set unset source alias readonly shift trap eval exec read test",
      ),
      c: "#[^\\n]*",
      s: "\"(?:\\\\.|[^\"\\\\])*\"?|'[^']*'?",
    },
    sql: {
      kw: words(
        "select from where insert into values update set delete create table drop alter add join left right inner outer on group by order having limit offset as and or not null is in like distinct union all primary key foreign references index view case when then else end count sum avg min max begin commit rollback",
      ),
      ci: true,
      c: "--[^\\n]*|/\\*[\\s\\S]*?(?:\\*/|$)",
      s: "'(?:''|[^'])*'?|\"[^\"]*\"?",
    },
    css: { kw: words("important"), c: "/\\*[\\s\\S]*?(?:\\*/|$)", s: "\"[^\"\\n]*\"?|'[^'\\n]*'?" },
    json: { kw: words("true false null"), c: "(?!)", s: "\"(?:\\\\.|[^\"\\\\\\n])*\"?" },
    xml: { kw: words(""), c: "<!--[\\s\\S]*?(?:-->|$)", s: "\"[^\"]*\"?|'[^']*'?", markup: true },
  };
  const ALIAS = {
    javascript: "js", jsx: "js", ts: "js", typescript: "js", tsx: "js", java: "js", kotlin: "js", kt: "js", c: "js", h: "js", cpp: "js", "c++": "js", cs: "js", csharp: "js", go: "js", golang: "js", rust: "js", rs: "js", swift: "js", php: "js", dart: "js", scala: "js", groovy: "js",
    python: "py", py: "py", python3: "py", ruby: "py", rb: "py",
    bash: "sh", shell: "sh", sh: "sh", zsh: "sh", powershell: "sh", ps1: "sh", bat: "sh", cmd: "sh", console: "sh",
    sql: "sql", mysql: "sql", postgres: "sql", sqlite: "sql",
    css: "css", scss: "css", less: "css",
    json: "json", jsonc: "json", yaml: "py", yml: "py", toml: "py", ini: "py",
    html: "xml", xml: "xml", svg: "xml", xhtml: "xml",
  };
  const NUM = "\\b(?:0x[\\da-fA-F]+|\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\b";
  const cache = {};
  function grammar(kind) {
    if (cache[kind]) return cache[kind];
    const g = LANGS[kind];
    const parts = [
      "(" + g.c + ")",
      "(" + g.s + ")",
      g.markup ? "(<\\/?[A-Za-z][\\w:-]*|\\/?>)" : "(" + NUM + ")",
      "([A-Za-z_$@][\\w$-]*)",
    ];
    return (cache[kind] = {
      re: new RegExp(parts.join("|"), "g"),
      kw: g.kw,
      ci: g.ci,
      markup: g.markup,
      css: kind === "css",
      json: kind === "json",
    });
  }
  function highlight(code, lang) {
    const kind = ALIAS[String(lang || "").toLowerCase()];
    const frag = document.createDocumentFragment();
    const put = (text, cls) => {
      if (!text) return;
      if (!cls) return frag.append(document.createTextNode(text));
      frag.append(el("span", cls, text));
    };
    if (!kind || code.length > 40000) {
      put(code);
      return frag;
    }
    const g = grammar(kind);
    g.re.lastIndex = 0;
    let last = 0, m;
    while ((m = g.re.exec(code))) {
      if (m[0] === "") {
        g.re.lastIndex++;
        continue;
      }
      put(code.slice(last, m.index));
      last = m.index + m[0].length;
      const next = code.slice(last).match(/^\s*(\(|:)/);
      if (m[1]) put(m[0], "tk-c");
      else if (m[2]) put(m[0], g.json && next && next[1] === ":" ? "tk-p" : "tk-s");
      else if (m[3]) put(m[0], g.markup ? "tk-t" : "tk-n");
      else {
        const w = m[4], key = g.ci ? w.toLowerCase() : w;
        if (g.kw.has(key)) put(w, "tk-k");
        else if (g.markup) put(w);
        else if (g.css && next && next[1] === ":") put(w, "tk-p");
        else if (next && next[1] === "(") put(w, "tk-f");
        else if (/^[A-Z][A-Za-z0-9]*$/.test(w) && w.length > 1) put(w, "tk-y");
        else if (w[0] === "@" || w[0] === "$") put(w, "tk-p");
        else put(w);
      }
    }
    put(code.slice(last));
    return frag;
  }

  /* ---------------- inline ---------------- */
  function safeUrl(u) {
    return /^https?:\/\/[^\s<>"]+$/i.test(u) ? u : "";
  }
  function inline(text, parent) {
    const re =
      /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*\*([^*\n]+?)\*\*\*|\*\*([^\n]+?)\*\*|__([^_\n]+?)__|~~([^~\n]+?)~~|\*([^\s*][^*\n]*?)\*(?!\*)|(?<![\w])_([^\s_][^_\n]*?)_(?![\w])|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(document.createTextNode(text.slice(last, m.index)));
      last = m.index + m[0].length;
      if (m[2] != null) parent.append(el("code", "md-code", m[2].trim()));
      else if (m[3] != null) {
        const s = el("strong");
        s.append(el("em", "", m[3]));
        parent.append(s);
      } else if (m[4] != null || m[5] != null) {
        const s = el("strong");
        inline(m[4] ?? m[5], s);
        parent.append(s);
      } else if (m[6] != null) {
        const s = el("del");
        inline(m[6], s);
        parent.append(s);
      } else if (m[7] != null || m[8] != null) {
        const s = el("em");
        inline(m[7] ?? m[8], s);
        parent.append(s);
      } else if (m[9] != null) {
        const url = safeUrl(m[10]);
        if (url) parent.append(link(m[9], url));
        else parent.append(document.createTextNode(m[0]));
      } else parent.append(link(m[11], safeUrl(m[11])));
    }
    if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
  }
  function link(label, url) {
    const a = el("a", "md-link", label);
    if (url) a.dataset.href = url;
    a.setAttribute("role", "link");
    a.tabIndex = 0;
    return a;
  }

  /* ---------------- blocks ---------------- */
  const isFence = (l) => /^\s{0,3}(```|~~~)/.test(l);
  const isHr = (l) => /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(l);
  const isHead = (l) => /^\s{0,3}#{1,6}\s+\S/.test(l);
  const isQuote = (l) => /^\s{0,3}>/.test(l);
  const listItem = (l) => l.match(/^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/);
  const isRow = (l) => /^\s*\|?.+\|.+/.test(l);
  const isSep = (l) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l) && l.includes("|");
  const cells = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

  function codeBlock(lang, code, open) {
    const box = el("div", "md-codeblock");
    const head = el("div", "md-codehead");
    head.append(el("span", "md-lang", (lang || "código").toLowerCase()));
    const copy = el("button", "md-copy", "Copiar");
    copy.type = "button";
    copy.dataset.copy = "1";
    head.append(copy);
    const pre = el("pre", "message-code");
    const c = el("code");
    c.append(highlight(code, lang));
    pre.append(c);
    box.append(head, pre);
    box._code = code;
    if (open) box.classList.add("open");
    return box;
  }

  const VERBS = { list: "Ver carpeta", read: "Leer", write: "Escribir", mkdir: "Crear carpeta" };
  function toolCard(lang, path, body) {
    const t = /^auren-(list|read|write|mkdir)$/.exec(lang || "");
    if (!t) return null;
    const card = el("div", "md-tool");
    const head = el("div", "md-toolhead");
    head.append(el("strong", "", VERBS[t[1]]), el("code", "", path || "."));
    card.append(head);
    if (t[1] === "write" && body) {
      const d = el("details", "md-tooldetail");
      d.append(el("summary", "", "Ver contenido"));
      const pre = el("pre", "message-code"), c = el("code");
      c.append(highlight(body, (path.match(/\.([\w]+)$/) || [])[1]));
      pre.append(c);
      d.append(pre);
      card.append(d);
    }
    return card;
  }

  function blocks(lines, parent) {
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = line.match(/^\s{0,3}(```+|~~~+)\s*([\w+#.-]*)([^\n]*)$/);
      if (fence) {
        const body = [];
        i++;
        let closed = false;
        while (i < lines.length) {
          if (new RegExp("^\\s{0,3}" + fence[1][0] + "{" + fence[1].length + ",}\\s*$").test(lines[i])) { closed = true; i++; break; }
          body.push(lines[i++]);
        }
        parent.append(toolCard(fence[2], fence[3].trim(), body.join("\n")) || codeBlock(fence[2], body.join("\n"), !closed));
        continue;
      }
      if (isHead(line)) {
        const m = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
        const h = el("h" + m[1].length, "md-h md-h" + m[1].length);
        inline(m[2], h);
        parent.append(h);
        i++;
        continue;
      }
      if (isHr(line)) { parent.append(el("hr", "md-hr")); i++; continue; }
      if (isQuote(line)) {
        const body = [];
        while (i < lines.length && isQuote(lines[i])) body.push(lines[i++].replace(/^\s{0,3}>\s?/, ""));
        const q = el("blockquote", "md-quote");
        blocks(body, q);
        parent.append(q);
        continue;
      }
      if (isRow(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
        const head = cells(line), aligns = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : ""));
        i += 2;
        const wrap = el("div", "md-tablewrap"), table = el("table", "md-table");
        const tr = el("tr");
        head.forEach((c, k) => { const th = el("th"); inline(c, th); if (aligns[k]) th.style.textAlign = aligns[k]; tr.append(th); });
        const thead = el("thead");
        thead.append(tr);
        table.append(thead);
        const tb = el("tbody");
        while (i < lines.length && lines[i].trim() && isRow(lines[i])) {
          const r = el("tr");
          cells(lines[i++]).forEach((c, k) => { const td = el("td"); inline(c, td); if (aligns[k]) td.style.textAlign = aligns[k]; r.append(td); });
          tb.append(r);
        }
        table.append(tb);
        wrap.append(table);
        parent.append(wrap);
        continue;
      }
      const li = listItem(line);
      if (li) {
        i = list(lines, i, parent);
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !isFence(lines[i]) && !isHead(lines[i]) && !isHr(lines[i]) && !isQuote(lines[i]) && !listItem(lines[i]) && !(isRow(lines[i]) && lines[i + 1] && isSep(lines[i + 1]))) para.push(lines[i++]);
      if (!para.length) { para.push(lines[i++]); }
      const p = el("p", "md-p");
      para.forEach((l, k) => { if (k) p.append(el("br")); inline(l.trim(), p); });
      parent.append(p);
    }
  }

  function list(lines, start, parent) {
    const first = listItem(lines[start]);
    const base = first[1].length;
    const ordered = /\d/.test(first[2]);
    const ul = el(ordered ? "ol" : "ul", "md-list");
    if (ordered && parseInt(first[2], 10) > 1) ul.start = parseInt(first[2], 10);
    let i = start;
    while (i < lines.length) {
      const m = listItem(lines[i]);
      if (!m || m[1].length < base) break;
      if (m[1].length > base) break;
      if (/\d/.test(m[2]) !== ordered) break;
      const item = el("li");
      const task = m[3].match(/^\[( |x|X)\]\s+(.*)$/);
      if (task) {
        item.className = "md-task";
        item.append(el("span", "md-check" + (task[1] === " " ? "" : " on"), task[1] === " " ? "" : "✓"));
        inline(task[2], item);
      } else inline(m[3], item);
      i++;
      const sub = [];
      while (i < lines.length) {
        const n = listItem(lines[i]);
        if (n && n[1].length <= base) break;
        if (!lines[i].trim()) {
          if (i + 1 < lines.length && (listItem(lines[i + 1]) ? listItem(lines[i + 1])[1].length > base : /^\s{2,}\S/.test(lines[i + 1]))) { sub.push(lines[i++]); continue; }
          break;
        }
        if (!n && !/^\s+/.test(lines[i])) break;
        sub.push(lines[i++]);
      }
      if (sub.length) {
        const cut = Math.min(...sub.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
        blocks(sub.map((l) => l.slice(Math.min(cut, l.length))), item);
      }
      ul.append(item);
      while (i < lines.length && !lines[i].trim() && listItem(lines[i + 1] || "") && listItem(lines[i + 1])[1].length === base) i++;
    }
    parent.append(ul);
    return i;
  }

  function render(text) {
    const root = el("div", "message-text md");
    blocks(clean(text).split("\n"), root);
    return root;
  }

  // Delegated clicks: code copy + links. Callbacks are supplied by the host page.
  function wire(root, handlers) {
    root.addEventListener("click", (e) => {
      const t = e.target;
      if (t.closest && t.closest(".md-copy")) {
        const box = t.closest(".md-codeblock");
        handlers.copy && handlers.copy(box ? box._code : "", t);
      } else if (t.closest && t.closest(".md-link")) {
        const a = t.closest(".md-link");
        if (a.dataset.href && handlers.link) handlers.link(a.dataset.href);
      }
    });
  }

  window.Md = { render, clean, highlight, wire };
})();
