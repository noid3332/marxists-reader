// The highlights page: every saved highlight by text, with chapters of one work shown together, search, notes,
// renaming, delete (confirmed, with undo),
// export (copy, Word, PDF, plain text, Zotero, Markdown; see highlights-export.js), and saving and restoring a
// backup file (JSON).
// Everything stays in the browser's extension storage.
(() => {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  const PREFIX = "marks:"; // reader.js saves each page's highlights under "marks:<host><path>"
  const FORMAT = "mia-reader-highlights";
  const THEMES = ["light", "sepia", "dark"];
  const $ = (id) => document.getElementById(id);
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  // The same colours as reader.js. Their names, if given, are saved under COLOR_NAMES_KEY.
  const COLORS = [
    { id: "yellow", label: "Yellow" },
    { id: "green", label: "Green" },
    { id: "orange", label: "Orange" },
    { id: "pink", label: "Pink" },
    { id: "purple", label: "Purple" },
  ];
  const COLOR_IDS = COLORS.map((c) => c.id);
  const COLOR_NAMES_KEY = "markColors";
  const colorOf = (r) => (COLOR_IDS.includes(r?.color) ? r.color : "yellow"); // older highlights have none

  let pages = []; // { key, url, title, marks, latest, folder, prefix, chapter }
  // How texts are shown, kept apart from the highlights so nothing stored about them changes: names given
  // to texts and chapters, the title and author given to works, and chapters taken out of their work.
  // { names: { [key]: name }, works: { [id]: { title, author } }, separate: [key] }
  const LAYOUT_KEY = "workLayout";
  let layout = { names: {}, works: {}, separate: [] };
  let colorNames = {}; // { purple: "Definition" }
  let colorFilter = new Set(); // colours to show; empty shows all
  let tagFilter = new Set(); // tags to show (any of them); empty shows all
  const isFiltering = () => !!(query.trim() || colorFilter.size || tagFilter.size);
  // Tags: short labels on a highlight, typed with commas between them. Same rules as reader.js.
  const tagsOf = (rec) => (Array.isArray(rec?.tags) ? rec.tags.filter((t) => typeof t === "string" && t.trim()) : []);
  function parseTags(text) {
    const seen = new Set();
    const out = [];
    for (const raw of String(text).split(",")) {
      const t = raw.trim().replace(/\s+/g, " ").slice(0, 40);
      if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
    }
    return out.slice(0, 20);
  }
  // Every tag in use, most used first.
  function allTags() {
    const count = new Map();
    for (const p of pages) for (const r of p.marks) for (const t of tagsOf(r)) count.set(t, (count.get(t) || 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }
  let query = "";
  let undo = null; // { key, recs } from the last delete

  /* ---------- Loading ---------- */

  async function load() {
    const all = (await api.storage.local.get(null)) || {};
    applyTheme(all.theme);
    colorNames = readColorNames(all[COLOR_NAMES_KEY]);
    layout = readLayout(all[LAYOUT_KEY]);
    pages = Object.entries(all)
      .filter(([key, list]) => key.startsWith(PREFIX) && Array.isArray(list))
      .map(([key, list]) => {
        const marks = list.filter((r) => r && typeof r.exact === "string" && r.exact.trim());
        marks.sort((a, b) => (a.start ?? 0) - (b.start ?? 0)); // reading order
        const meta = [...marks].sort((a, b) => (b.created ?? 0) - (a.created ?? 0)).find((r) => r.title) || {};
        const title = meta.title || fallbackTitle(key);
        const parts = title.split(": ");
        return {
          key,
          marks,
          title,
          url: meta.url || fallbackUrl(key),
          latest: Math.max(0, ...marks.map((r) => r.created || 0)),
          // For finding chapters of one work: the folder the page is in, and the start of its title.
          // MIA titles chapters "Author: Work: Chapter", so the first two parts name the work.
          folder: key.slice(PREFIX.length, key.lastIndexOf("/") + 1),
          prefix: parts.length >= 3 ? parts.slice(0, 2).join(": ") : null,
          chapter: parts.length >= 3 ? parts.slice(2).join(": ") : title,
        };
      })
      .filter((p) => p.marks.length)
      .sort((a, b) => b.latest - a.latest); // most recently highlighted first
    render();
  }

  function readLayout(v) {
    const names = v?.names && typeof v.names === "object"
      ? Object.fromEntries(Object.entries(v.names).filter(([, n]) => typeof n === "string" && n.trim()).map(([k, n]) => [k, n.trim()]))
      : {};
    const works = v?.works && typeof v.works === "object"
      ? Object.fromEntries(Object.entries(v.works)
        .filter(([, w]) => w && typeof w === "object" && (typeof w.title === "string" || typeof w.author === "string"))
        .map(([k, w]) => [k, { title: String(w.title || "").trim(), author: String(w.author ?? "").trim() }]))
      : {};
    const separate = Array.isArray(v?.separate) ? v.separate.filter((k) => typeof k === "string") : [];
    return { names, works, separate };
  }

  function storeLayout() {
    const empty = !Object.keys(layout.names).length && !Object.keys(layout.works).length && !layout.separate.length;
    return empty ? api.storage.local.remove(LAYOUT_KEY) : api.storage.local.set({ [LAYOUT_KEY]: layout });
  }

  /* ---------- Works: chapters shown together ---------- */

  // Pages in the same folder whose titles start with the same "Author: Work" are chapters of one work.
  // Both must hold: some folders hold a month of separate articles, and those titles don't share a work.
  const bucketOf = (p) => (p.prefix ? `work:${p.folder}|${p.prefix}` : null);

  // Which work each page belongs to, from all saved pages (so a search doesn't break works apart).
  // A work needs at least two chapters; chapters taken out ("Show separately") don't count.
  function workIds() {
    const members = new Map();
    for (const p of pages) {
      const id = bucketOf(p);
      if (!id || layout.separate.includes(p.key)) continue;
      if (!members.has(id)) members.set(id, []);
      members.get(id).push(p.key);
    }
    const of = new Map();
    for (const [id, keys] of members) if (keys.length >= 2) for (const k of keys) of.set(k, id);
    return of;
  }

  // Whether a page that was taken out would be part of a work again if put back.
  function couldRejoin(p) {
    const id = bucketOf(p);
    return !!id && layout.separate.includes(p.key)
      && pages.some((o) => o !== p && bucketOf(o) === id && !layout.separate.includes(o.key));
  }

  // A standalone text's title and author, like a work's: until set, from its page title, where MIA puts
  // the author first ("Michael Parenti: Friendly Feudalism: The Tibet Myth"). A title without "Author: "
  // stays whole, with no author. A text renamed before authors existed keeps its name as the title.
  function textInfo(p) {
    const parts = p.title.split(": ");
    const defaults = parts.length >= 2 ? { author: parts[0], title: parts.slice(1).join(": ") } : { author: "", title: p.title };
    const set = layout.works[p.key];
    return {
      title: set?.title || layout.names[p.key] || defaults.title,
      author: set ? set.author : defaults.author,
      defaults,
      renamed: !!(set || layout.names[p.key]),
    };
  }
  const textName = (p) => textInfo(p).title;
  const chapterName = (p) => layout.names[p.key] || p.chapter;
  // A work's title and author. Until they are set, both come from the page titles ("Lenin: 1916/imp-hsc":
  // author "Lenin", title "1916/imp-hsc"). A work renamed before authors existed keeps its name as the title.
  function workInfo(id, list) {
    const parts = list[0].prefix.split(": ");
    const defaults = { author: parts[0], title: parts.slice(1).join(": ") };
    const set = layout.works[id];
    return {
      title: set?.title || layout.names[id] || defaults.title,
      author: set ? set.author : defaults.author,
      defaults,
      renamed: !!(set || layout.names[id]),
    };
  }
  const workName = (id, list) => workInfo(id, list).title;
  // A work's address: the folder its chapters are in.
  const workUrl = (list) => list[0].url.slice(0, list[0].url.lastIndexOf("/") + 1);

  // The list as shown: standalone texts and works (with their chapters in address order: ch01, ch02, ...),
  // most recently highlighted first.
  function arrange(list) {
    const of = workIds();
    const out = [];
    const works = new Map();
    for (const p of list) {
      const id = of.get(p.key);
      if (!id) { out.push({ type: "text", page: p, latest: p.latest }); continue; }
      if (!works.has(id)) {
        const w = { type: "work", id, pages: [], latest: 0 };
        works.set(id, w);
        out.push(w);
      }
      const w = works.get(id);
      w.pages.push(p);
      w.latest = Math.max(w.latest, p.latest);
    }
    for (const w of works.values()) w.pages.sort((a, b) => a.url.localeCompare(b.url, undefined, { numeric: true }));
    return out.sort((a, b) => b.latest - a.latest);
  }

  function readColorNames(v) {
    if (!v || typeof v !== "object") return {};
    return Object.fromEntries(Object.entries(v)
      .filter(([k, n]) => COLOR_IDS.includes(k) && typeof n === "string" && n.trim())
      .map(([k, n]) => [k, n.trim()]));
  }

  const colorName = (id) => colorNames[id] || COLORS.find((c) => c.id === id).label;

  // Highlights saved before titles and addresses were stored: rebuild from the storage key.
  function fallbackUrl(key) {
    const rest = key.slice(PREFIX.length);
    const host = rest.split("/")[0];
    return `https://${host.split(".").length === 2 ? "www." : ""}${rest}`;
  }

  function fallbackTitle(key) {
    const path = key.slice(PREFIX.length).replace(/\/$/, "");
    const last = path.split("/").pop() || path;
    try { return decodeURIComponent(last); } catch { return last; }
  }

  function applyTheme(theme) {
    const t = THEMES.includes(theme) ? theme : darkQuery.matches ? "dark" : "light";
    document.documentElement.dataset.miarTheme = t;
  }

  /* ---------- Showing ---------- */

  const squash = (s) => s.replace(/\s+/g, " ").trim();
  const total = () => pages.reduce((n, p) => n + p.marks.length, 0);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  // Pages and highlights in the chosen colours, with any of the chosen tags, and matching the search. A search
  // matches the text, the note, the tags, the colour's name, or the title (a match on the title keeps all of
  // that work's highlights).
  function shown() {
    const q = query.trim().toLowerCase();
    if (!isFiltering()) return pages;
    const of = workIds();
    const workText = (p) => {
      if (!of.has(p.key)) return "";
      const id = of.get(p.key);
      const info = workInfo(id, pages.filter((o) => of.get(o.key) === id));
      return `${info.title} ${info.author}`;
    };
    const textText = (p) => { const info = textInfo(p); return `${info.title} ${info.author}`; };
    const titleMatches = (p) => [p.title, textText(p), workText(p)].some((t) => (t || "").toLowerCase().includes(q));
    const matches = (r) => squash(r.exact).toLowerCase().includes(q)
      || (r.note || "").toLowerCase().includes(q)
      || tagsOf(r).some((t) => t.toLowerCase().includes(q))
      || (colorNames[colorOf(r)] || "").toLowerCase().includes(q);
    return pages
      .map((p) => {
        const marks = p.marks.filter((r) => (!colorFilter.size || colorFilter.has(colorOf(r)))
          && (!tagFilter.size || tagsOf(r).some((t) => tagFilter.has(t))));
        return { ...p, marks: !q || titleMatches(p) ? marks : marks.filter(matches) };
      })
      .filter((p) => p.marks.length);
  }

  // What the exports get: the texts shown in the order shown, each with its marks and their colour names.
  // A chapter of a work also carries the work's name and address (work, workUrl) and its own name as title.
  function forExport(list) {
    const withLabels = (p) => p.marks.map((r) => ({ ...r, label: colorNames[colorOf(r)] || "" }));
    return arrange(list).flatMap((e) => (e.type === "text"
      ? [{ ...e.page, title: textInfo(e.page).title, author: textInfo(e.page).author, marks: withLabels(e.page) }]
      : e.pages.map((p) => {
        const info = workInfo(e.id, e.pages);
        return { ...p, title: chapterName(p), work: info.title, author: info.author, workUrl: workUrl(e.pages), marks: withLabels(p) };
      })));
  }

  function el(tag, props = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    e.append(...children);
    return e;
  }

  function render() {
    closeRowMenu();
    const list = shown();
    const n = total();
    const visible = list.reduce((k, p) => k + p.marks.length, 0);
    $("summary").textContent = !n
      ? ""
      : isFiltering()
        ? `Showing ${visible} of ${plural(n, "highlight", "highlights")}`
        : `${plural(n, "highlight", "highlights")} in ${plural(arrange(pages).length, "text", "texts")}`;
    $("export-btn").disabled = !visible;
    $("backup").disabled = !n;
    // With nothing saved, only the Backup menu stays in the header (to restore a backup); the welcome explains the rest.
    document.body.classList.toggle("empty-list", !n);
    renderFilters();

    const main = $("list");
    if (!n) {
      main.replaceChildren(renderWelcome());
      return;
    }
    if (!list.length) {
      main.replaceChildren(el("p", { class: "empty", text: query.trim() ? "No highlights match your search." : "No highlights with the chosen colours and tags." }));
      return;
    }
    main.replaceChildren(...arrange(list).map((e) => (e.type === "work" ? renderGroup(e) : renderText(e.page))));
  }

  // For someone who hasn't highlighted anything yet, for example after clicking the extension's icon
  // straight after installing it: a way to the site and the three steps to a first highlight.
  function renderWelcome() {
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform || "");
    return el("section", { class: "welcome", "aria-labelledby": "welcome-title" },
      el("h2", { id: "welcome-title", text: "No highlights yet" }),
      el("p", { text: "Passages you highlight on marxists.org are collected here, where you can search them, add notes and export them." }),
      el("a", { class: "go", href: "https://www.marxists.org/", text: "Go to marxists.org" }),
      el("ol", { class: "steps" },
        el("li", { text: "Open any text on the site. The reader switches on by itself for texts." }),
        el("li", {}, "Select a passage, then pick a colour in the menu that opens above it, or press ",
          el("kbd", { text: isMac ? "⌥M" : "Alt+M" }), "."),
        el("li", { text: "Come back here with the extension's icon in your browser toolbar." })),
      el("p", { class: "welcome-note", text: "Restoring highlights from a backup file? Choose Backup at the top of this page, then Restore from a backup file." }));
  }

  // Texts can be folded to their heading. Which ones is remembered on this page (localStorage). While a
  // search or a colour filter is on, everything shows unfolded, so no match is hidden.
  const FOLD_KEY = "miar-folded";
  const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const folded = new Set((() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY)) || []; } catch { return []; } })());
  function setFolded(key, fold) {
    if (fold) folded.add(key);
    else folded.delete(key);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...folded])); } catch { /* storage blocked: just not remembered */ }
  }

  // The "⋯" menus on quotes and headings: one floating list at a time, built when opened. Items are
  // { text, cls, run } or { text, cls, href } (a real link, so it can open in a new tab), and
  // danger: true for deleting. Escape, a click elsewhere, or choosing closes it.
  let rowMenu = null; // { list, btn }
  const DOTS = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.3" fill="currentColor"/><circle cx="8" cy="8" r="1.3" fill="currentColor"/><circle cx="12.5" cy="8" r="1.3" fill="currentColor"/></svg>';
  function moreButton(label, items) {
    const b = el("button", { type: "button", class: "more", "aria-haspopup": "menu", "aria-expanded": "false", title: label, "aria-label": label });
    b.innerHTML = DOTS;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const wasOpen = rowMenu?.btn === b;
      closeRowMenu();
      if (!wasOpen) openRowMenu(b, items());
    });
    return b;
  }
  function openRowMenu(btn, items) {
    const list = el("div", { class: "menu-list row-menu", role: "menu" }, ...items.map((it) => {
      const props = { role: "menuitem", class: `${it.cls}${it.danger ? " danger-item" : ""}`, text: it.text };
      if (it.href) return el("a", { ...props, href: it.href });
      return el("button", { ...props, type: "button", onclick: () => { closeRowMenu(); it.run(); } });
    }));
    document.body.append(list);
    const r = btn.getBoundingClientRect();
    const w = list.offsetWidth;
    list.style.left = Math.max(8, Math.min(r.right - w, document.documentElement.clientWidth - w - 8)) + window.scrollX + "px";
    list.style.top = r.bottom + 6 + window.scrollY + "px";
    btn.setAttribute("aria-expanded", "true");
    rowMenu = { list, btn };
    list.querySelector("a, button")?.focus();
    list.addEventListener("keydown", (e) => {
      const all = [...list.querySelectorAll("a, button")];
      const i = all.indexOf(document.activeElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length].focus();
      }
    });
  }
  function closeRowMenu({ focus = false } = {}) {
    if (!rowMenu) return;
    rowMenu.btn.setAttribute("aria-expanded", "false");
    if (focus) rowMenu.btn.focus();
    rowMenu.list.remove();
    rowMenu = null;
  }
  document.addEventListener("click", (e) => { if (rowMenu && !rowMenu.list.contains(e.target)) closeRowMenu(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && rowMenu) closeRowMenu({ focus: true }); });

  const countText = (marks) => {
    const notes = marks.filter((r) => r.note).length;
    return `${plural(marks.length, "highlight", "highlights")}${notes ? `, ${plural(notes, "note", "notes")}` : ""}`;
  };

  // The arrow that folds a section (a text or a work) to its heading. `body` is what it hides.
  function foldButton(section, body, key, label) {
    const filtering = isFiltering();
    const isFolded = !filtering && folded.has(key);
    section.classList.toggle("folded", isFolded);
    const fold = el("button", {
      type: "button", class: "fold", "aria-expanded": String(!isFolded), "aria-controls": body.id,
      title: isFolded ? "Show the highlights" : "Fold away the highlights", "aria-label": `${isFolded ? "Show" : "Fold"} highlights from ${label}`,
      onclick: () => {
        const nowFolded = !section.classList.contains("folded");
        section.classList.toggle("folded", nowFolded);
        if (!nowFolded && !reducedMotion()) {
          body.animate([{ opacity: 0, transform: "translateY(-3px)" }, { opacity: 1, transform: "none" }], { duration: 160, easing: "ease-out" });
        }
        fold.setAttribute("aria-expanded", String(!nowFolded));
        fold.setAttribute("aria-label", `${nowFolded ? "Show" : "Fold"} highlights from ${label}`);
        fold.title = nowFolded ? "Show the highlights" : "Fold away the highlights";
        setFolded(key, nowFolded);
      },
    }, el("span", { class: "fold-arrow", "aria-hidden": "true" }));
    fold.disabled = filtering;
    return fold;
  }

  function deleteAllItem(p, label) {
    return {
      text: "Delete all highlights", cls: "menu-delete-all", danger: true,
      run: async () => {
        const n = p.marks.length;
        const ok = await confirmDelete({
          title: n === 1 ? "Delete the highlight from this text?" : `Delete all ${n} highlights from this text?`,
          body: `From “${label}”. ${n === 1 ? "It" : "They"} will also disappear from the text itself. You can undo this straight after.`,
          button: n === 1 ? "Delete" : `Delete ${n} highlights`,
        });
        if (ok) remove(p.key, p.marks.map((r) => r.id));
      },
    };
  }

  // Rename (title and author) is a button of its own on works and standalone texts, not in a "⋯" menu.
  function renameWorkButton(id, info, original, what = "work") {
    const b = el("button", { type: "button", class: "head-btn rename-work", title: `Set this ${what}'s title and author`, onclick: () => renameWork(id, info, original, what) });
    b.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5l3 3-7.5 7.5H3v-3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg><span>Rename</span>';
    return b;
  }

  const renameItem = (id, current, original, what) => ({ text: `Rename ${what}`, cls: "menu-rename", run: () => rename(id, current, original, what) });

  // A text on its own.
  function renderText(p) {
    const info = textInfo(p);
    const name = info.title;
    const quotes = el("ol", { class: "quotes", id: `q-${p.key}` }, ...p.marks.map((r) => renderQuote(p, r)));
    const section = el("section", { class: "work", "data-key": p.key });
    const more = moreButton(`More for ${name}`, () => [
      ...(couldRejoin(p) ? [{
        text: "Back into its work", cls: "menu-rejoin",
        run: () => { layout.separate = layout.separate.filter((k) => k !== p.key); storeLayout(); },
      }] : []),
      deleteAllItem(p, name),
    ]);
    const actions = el("div", { class: "head-actions" }, renameWorkButton(p.key, info, p.title, "text"), more);
    const h2 = el("h2", { dir: "auto" }, el("a", { href: p.url, text: name }));
    if (info.renamed) h2.title = `Page title: ${p.title}`;
    section.append(
      el("div", { class: "work-head" },
        foldButton(section, quotes, p.key, name),
        el("div", { class: "work-title" },
          h2,
          el("p", { class: "work-url", text: `${info.author ? `${info.author} · ` : ""}${p.url}` }),
          el("p", { class: "work-count", text: countText(p.marks) })),
        actions),
      quotes);
    return section;
  }

  // A work: chapters from the same folder whose titles name the same work, each under its own heading.
  function renderGroup(w) {
    const info = workInfo(w.id, w.pages);
    const name = info.title;
    const marks = w.pages.flatMap((p) => p.marks);
    const body = el("div", { class: "chapters", id: `c-${w.id}` }, ...w.pages.map((p) => {
      const chapter = chapterName(p);
      const h3 = el("h3", { dir: "auto" }, el("a", { href: p.url, text: chapter }));
      if (chapter !== p.chapter) h3.title = `Page title: ${p.title}`;
      return el("div", { class: "chapter", "data-key": p.key },
        el("div", { class: "chapter-head" },
          h3,
          moreButton(`More for ${chapter}`, () => [
            renameItem(p.key, chapter, p.chapter, "chapter"),
            {
              text: "Show separately", cls: "menu-separate",
              run: () => { layout.separate = [...new Set([...layout.separate, p.key])]; storeLayout(); },
            },
            deleteAllItem(p, chapter),
          ])),
        el("ol", { class: "quotes" }, ...p.marks.map((r) => renderQuote(p, r))));
    }));
    const section = el("section", { class: "work group", "data-key": w.id });
    const h2 = el("h2", { dir: "auto", text: name });
    if (info.renamed) h2.title = `From the page titles: ${w.pages[0].prefix}`;
    section.append(
      el("div", { class: "work-head" },
        foldButton(section, body, w.id, name),
        el("div", { class: "work-title" },
          h2,
          el("p", { class: "work-url", text: `${info.author ? `${info.author} · ` : ""}${plural(w.pages.length, "chapter", "chapters")} · ${workUrl(w.pages)}` }),
          el("p", { class: "work-count", text: countText(marks) })),
        renameWorkButton(w.id, info, w.pages[0].prefix)),
      body);
    return section;
  }

  // Rename a work, a chapter or a text. The name is kept apart from the highlights; "Use the original"
  // brings back the name from the page.
  function rename(id, current, original, what) {
    const d = $("rename");
    $("rename-title").textContent = `Rename this ${what}`;
    $("rename-original").textContent = `Original: ${original}`;
    $("rename-label").textContent = "Name";
    $("rename-author-row").hidden = true;
    renameSuggest = { authors: [], titles: [] };
    const input = $("rename-input");
    input.value = current;
    $("rename-reset").hidden = current === original;
    d.returnValue = "cancel";
    d.showModal();
    input.select();
    d.addEventListener("close", async () => {
      const value = input.value.trim();
      if (d.returnValue === "reset" || (d.returnValue === "save" && (!value || value === original))) delete layout.names[id];
      else if (d.returnValue === "save") layout.names[id] = value.slice(0, 200);
      else return;
      await storeLayout();
    }, { once: true });
  }

  // Suggestions in the rename dialog: authors and titles already in the library, so a new work by an author
  // you have can take the same spelling. Filled when the dialog opens; chapters get none.
  let renameSuggest = { authors: [], titles: [] };
  function libraryNames() {
    const authors = new Map();
    const titles = new Set();
    for (const e of arrange(pages)) {
      const info = e.type === "work" ? workInfo(e.id, e.pages) : textInfo(e.page);
      if (info.author) authors.set(info.author, (authors.get(info.author) || 0) + 1);
      if (info.title) titles.add(info.title);
    }
    return { authors: [...authors].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([a]) => a), titles: [...titles] };
  }

  // A short list under a text field of matching options (up to six). Arrow keys and Enter, or a click, pick
  // one. It opens as you type, or on clicking into the field while it is empty.
  function attachSuggest(input, getOptions) {
    const list = el("div", { class: "menu-list suggest-list", role: "listbox" });
    list.hidden = true;
    input.after(list);
    let items = [];
    let active = -1;
    const mark = () => [...list.children].forEach((b, i) => b.classList.toggle("active", i === active));
    const pick = (o) => { input.value = o; list.hidden = true; input.focus(); };
    const update = (onFocus = false) => {
      const v = input.value.trim().toLowerCase();
      items = onFocus && v ? [] : getOptions().filter((o) => o.toLowerCase() !== v && (!v || o.toLowerCase().includes(v))).slice(0, 6);
      active = -1;
      list.replaceChildren(...items.map((o) => {
        const b = el("button", { type: "button", role: "option", class: "suggest-item", text: o, onclick: () => pick(o) });
        b.addEventListener("mousedown", (e) => e.preventDefault()); // keep the focus in the field
        return b;
      }));
      list.hidden = !items.length;
    };
    input.addEventListener("input", () => update());
    input.addEventListener("focus", () => update(true));
    input.addEventListener("blur", () => { list.hidden = true; });
    input.addEventListener("keydown", (e) => {
      if (list.hidden) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        mark();
      } else if (e.key === "Enter" && active >= 0) {
        e.preventDefault();
        pick(items[active]);
      } else if (e.key === "Escape") {
        e.preventDefault(); // close the list, not the dialog
        list.hidden = true;
      }
    });
  }
  attachSuggest($("rename-input"), () => renameSuggest.titles);
  attachSuggest($("rename-author"), () => renameSuggest.authors);

  // The title and author of a work or a standalone text. Saving what the page title gives (or an empty
  // title) goes back to it.
  function renameWork(id, info, original, what = "work") {
    renameSuggest = libraryNames();
    const d = $("rename");
    $("rename-title").textContent = `Rename this ${what}`;
    $("rename-original").textContent = `${what === "work" ? "From the page titles" : "Page title"}: ${original}`;
    $("rename-label").textContent = "Title";
    $("rename-author-row").hidden = false;
    const title = $("rename-input");
    const author = $("rename-author");
    title.value = info.title;
    author.value = info.author;
    $("rename-reset").hidden = !info.renamed;
    d.returnValue = "cancel";
    d.showModal();
    title.select();
    d.addEventListener("close", async () => {
      if (d.returnValue !== "save" && d.returnValue !== "reset") return;
      const t = title.value.trim().slice(0, 200) || info.defaults.title;
      const a = author.value.trim().slice(0, 200);
      delete layout.names[id];
      if (d.returnValue === "reset" || (t === info.defaults.title && a === info.defaults.author)) delete layout.works[id];
      else layout.works[id] = { title: t, author: a };
      await storeLayout();
    }, { once: true });
  }

  // A quote: the highlighted passage, its note in a card under it (click to edit), and a line with the date,
  // the colour's name, Open in text, and "⋯" for the note and deleting.
  function renderQuote(p, r) {
    const meta = el("div", { class: "meta" });
    if (r.created) meta.append(el("time", { datetime: new Date(r.created).toISOString(), text: new Date(r.created).toLocaleDateString() }));
    if (colorNames[colorOf(r)]) meta.append(el("span", { class: "color-name", "data-color": colorOf(r), text: colorNames[colorOf(r)] }));
    for (const t of tagsOf(r)) {
      meta.append(el("button", { type: "button", class: "tag", text: t, title: tagFilter.has(t) ? `Stop showing only “${t}”` : `Show only highlights tagged “${t}”`, onclick: () => toggleTag(t) }));
    }
    if (r.missing) meta.append(el("span", { class: "missing", text: "Not found on the page any more", title: "The page changed since this was highlighted, so it can't be shown there" }));
    meta.append(
      el("a", { class: "open-link", href: fragmentUrl(p.url, r.exact, r.id), text: "Open in text" }),
      moreButton("More for this highlight", () => [
        { text: r.note || tagsOf(r).length ? "Edit note and tags" : "Add note or tags", cls: "menu-note", run: () => editNote(li, p.key, r) },
        {
          text: "Delete highlight", cls: "menu-delete", danger: true,
          run: async () => {
            const ok = await confirmDelete({
              title: "Delete this highlight?",
              quote: squash(r.exact),
              color: colorOf(r),
              body: `It will also disappear from the text itself${r.note ? ", with its note" : ""}. You can undo this straight after.`,
            });
            if (ok) remove(p.key, [r.id]);
          },
        },
      ]));
    const li = el("li", { class: "quote", "data-color": colorOf(r) }, el("blockquote", { dir: "auto", text: squash(r.exact) }));
    if (r.note) {
      li.append(el("button", {
        type: "button", class: "note", dir: "auto", title: "Edit the note", "aria-label": `Note: ${r.note}. Edit the note`,
        onclick: () => editNote(li, p.key, r),
      }, el("span", { class: "note-body", text: r.note })));
    }
    li.append(meta);
    return li;
  }

  // Edit a note in place: a text box where the note was, with Save and Cancel.
  function editNote(li, key, r) {
    if (li.querySelector(".note-edit")) return;
    const box = el("textarea", { class: "note-text", maxlength: "5000", rows: "3", dir: "auto", placeholder: "Write a note", "aria-label": "Note on this highlight" });
    box.value = r.note || "";
    const tagBox = el("input", { type: "text", class: "tag-text", maxlength: "400", dir: "auto", placeholder: "Tags, separated by commas", "aria-label": "Tags for this highlight, separated by commas" });
    tagBox.value = tagsOf(r).join(", ");
    const suggest = el("div", { class: "tag-suggestions", "aria-label": "Tags used before" });
    // Tags used before that match what is typed after the last comma; clicking one completes it.
    const offer = () => {
      const value = tagBox.value;
      const head = value.slice(0, value.lastIndexOf(",") + 1);
      const typed = value.slice(head.length).trim().toLowerCase();
      const have = new Set(parseTags(head).map((t) => t.toLowerCase()));
      const options = allTags().map(([t]) => t)
        .filter((t) => !have.has(t.toLowerCase()) && t.toLowerCase() !== typed && (!typed || t.toLowerCase().includes(typed))).slice(0, 8);
      suggest.replaceChildren(...options.map((t) => el("button", {
        type: "button", class: "tag-suggest", text: t,
        onclick: () => { tagBox.value = `${head}${head ? " " : ""}${t}, `; tagBox.focus(); offer(); },
      })));
      suggest.hidden = !options.length;
    };
    tagBox.addEventListener("input", offer);
    tagBox.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); form.requestSubmit(); } });
    const close = () => { form.remove(); if (shown) shown.hidden = false; li.querySelector(".meta").hidden = false; };
    const form = el("form", {
      class: "note-edit",
      onsubmit: async (e) => {
        e.preventDefault();
        await setNote(key, r.id, box.value, parseTags(tagBox.value));
        close();
      },
    }, box, tagBox, suggest, el("div", { class: "note-buttons" },
      // Deletes just the note; the highlight stays. Only for a note that is already saved.
      ...(r.note ? [el("button", {
        type: "button", class: "quiet delete-note", text: "Delete note",
        onclick: async () => { await setNote(key, r.id, ""); close(); },
      })] : []),
      el("button", { type: "button", text: "Cancel", onclick: close }),
      el("button", { type: "submit", class: "primary", text: "Save" })));
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); close(); }
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
    });
    const shown = li.querySelector(".note");
    if (shown) shown.hidden = true;
    li.querySelector(".meta").hidden = true;
    li.querySelector("blockquote").after(form);
    offer();
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }

  // A link to the passage. #miar-mark-<id> has the reader switch on for that page and go to the highlight.
  // The text fragment after it (Chrome, Edge, Safari) still finds the passage if the highlight can't be
  // placed any more. Long passages are matched by their first and last words.
  function fragmentUrl(url, exact, id) {
    const enc = (s) => encodeURIComponent(s).replace(/-/g, "%2D");
    const text = squash(exact);
    const words = text.split(" ");
    let directive;
    if (text.length <= 80) directive = enc(text);
    else if (words.length >= 8) directive = `${enc(words.slice(0, 4).join(" "))},${enc(words.slice(-4).join(" "))}`;
    else directive = `${enc(text.slice(0, 20))},${enc(text.slice(-20))}`; // few spaces: Chinese, Japanese, Korean
    return `${url}#${id ? `miar-mark-${id}` : ""}:~:text=${directive}`;
  }

  // One chip per colour in use, with its count. Chips toggle; with none on, every colour shows.
  function renderFilters() {
    const counts = new Map();
    for (const p of pages) for (const r of p.marks) counts.set(colorOf(r), (counts.get(colorOf(r)) || 0) + 1);
    for (const id of colorFilter) if (!counts.has(id)) colorFilter.delete(id);
    const box = $("filters");
    box.hidden = !counts.size;
    const chips = COLORS.filter((c) => counts.has(c.id)).map((c) => el("button", {
      type: "button", class: "chip", "data-color": c.id, "aria-pressed": String(colorFilter.has(c.id)),
      title: colorFilter.has(c.id) ? `Stop showing only ${colorName(c.id)}` : `Show ${colorName(c.id)} highlights`,
      onclick: () => {
        if (colorFilter.has(c.id)) colorFilter.delete(c.id);
        else colorFilter.add(c.id);
        render();
      },
    }, el("span", { class: "chip-dot", "aria-hidden": "true" }), el("span", { text: colorName(c.id) }), el("span", { class: "chip-count", text: String(counts.get(c.id)) })));
    const tags = allTags();
    for (const t of tagFilter) if (!tags.some(([x]) => x === t)) tagFilter.delete(t);
    const groups = [el("div", { class: "filter-group" }, el("span", { class: "filters-label", text: "Colours" }), ...chips,
      el("button", { type: "button", class: "chip-link", text: "Name colours", onclick: nameColors }))];
    if (tags.length) {
      groups.push(el("div", { class: "filter-group" }, el("span", { class: "filters-label", text: "Tags" }),
        ...tags.map(([t, n]) => el("button", {
          type: "button", class: "chip tag-filter", "data-tag": t, "aria-pressed": String(tagFilter.has(t)),
          title: tagFilter.has(t) ? `Stop showing only “${t}”` : `Show highlights tagged “${t}”`,
          onclick: () => toggleTag(t),
        }, el("span", { text: t }), el("span", { class: "chip-count", text: String(n) })))));
    }
    box.replaceChildren(...groups);
  }

  function toggleTag(t) {
    if (tagFilter.has(t)) tagFilter.delete(t);
    else tagFilter.add(t);
    render();
  }

  // A name for each colour, such as "Definition" for purple. Saved for every text, and shown in the reader too.
  function nameColors() {
    const d = $("names");
    const fields = $("names-fields");
    fields.replaceChildren(...COLORS.map((c) => el("label", { class: "name-row", "data-color": c.id },
      el("span", { class: "chip-dot", "aria-hidden": "true" }),
      el("span", { class: "name-label", text: c.label }),
      el("input", { type: "text", name: c.id, maxlength: "40", placeholder: "No name", value: colorNames[c.id] || "", "aria-label": `Name for ${c.label}`, dir: "auto" }))));
    d.returnValue = "cancel";
    d.showModal();
    d.addEventListener("close", async () => {
      if (d.returnValue !== "save") return;
      const names = readColorNames(Object.fromEntries([...fields.querySelectorAll("input")].map((i) => [i.name, i.value])));
      await (Object.keys(names).length ? api.storage.local.set({ [COLOR_NAMES_KEY]: names }) : api.storage.local.remove(COLOR_NAMES_KEY));
      status("Saved the colour names.");
    }, { once: true });
  }

  /* ---------- Changing ---------- */

  async function remove(key, ids) {
    const cur = (await api.storage.local.get(key))[key] || [];
    const recs = cur.filter((r) => ids.includes(r.id));
    const next = cur.filter((r) => !ids.includes(r.id));
    await (next.length ? api.storage.local.set({ [key]: next }) : api.storage.local.remove(key));
    undo = { key, recs };
    status(`Deleted ${plural(recs.length, "highlight", "highlights")}.`, { label: "Undo", run: restore });
  }

  // Save a highlight's note, and its tags when given (tags left out: unchanged).
  async function setNote(key, id, text, tags = null) {
    const note = String(text).trim().slice(0, 5000);
    const cur = (await api.storage.local.get(key))[key] || [];
    const next = cur.map((r) => {
      if (r?.id !== id) return r;
      const { note: _old, ...rest } = r;
      const out = note ? { ...rest, note } : rest;
      if (tags !== null) { delete out.tags; if (tags.length) out.tags = tags; }
      return out;
    });
    await api.storage.local.set({ [key]: next });
    status(tags === null ? (note ? "Saved the note." : "Removed the note.") : "Saved.");
  }

  async function restore() {
    if (!undo) return;
    const { key, recs } = undo;
    undo = null;
    const cur = (await api.storage.local.get(key))[key] || [];
    const have = new Set(cur.map((r) => r.id));
    await api.storage.local.set({ [key]: [...cur, ...recs.filter((r) => !have.has(r.id))] });
    status(`Restored ${plural(recs.length, "highlight", "highlights")}.`);
  }

  // Ask before deleting. Resolves true only for the Delete button; Cancel, Escape and closing say no.
  function confirmDelete({ title, body, quote = null, color = "yellow", button = "Delete" }) {
    const d = $("confirm");
    $("confirm-title").textContent = title;
    $("confirm-body").textContent = body;
    $("confirm-quote").textContent = quote || "";
    $("confirm-quote").hidden = !quote;
    $("confirm-quote").dataset.color = color;
    $("confirm-delete").textContent = button;
    d.returnValue = "cancel";
    d.showModal();
    return new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue === "delete"), { once: true }));
  }

  function status(text, action = null) {
    const s = $("status");
    s.replaceChildren(text);
    if (action) s.append(" ", el("button", { type: "button", text: action.label, onclick: action.run }));
  }

  /* ---------- Export, backup, import ---------- */

  const today = () => new Date().toISOString().slice(0, 10);

  function toMarkdown(list) {
    const md = (s) => s.replace(/([\\[\]])/g, "\\$1");
    const lines = ["# Highlights", "", `Exported from Marxists Internet Archive Reader on ${today()}.`, ""];
    const link = (u) => u.replace(/\)/g, "%29");
    let work = null;
    for (const p of list) {
      if (p.work && p.work !== work) {
        lines.push(`## [${md(p.work)}](${link(p.workUrl)})`, "");
        if (p.author) lines.push(`By ${md(p.author)}`, "");
      }
      work = p.work || null;
      lines.push(`${p.work ? "###" : "##"} [${md(p.title)}](${link(p.url)})`, "");
      if (!p.work && p.author) lines.push(`By ${md(p.author)}`, "");
      for (const r of p.marks) {
        lines.push(`> ${squash(r.exact)}`, "");
        if (r.label) lines.push(`*${r.label.replace(/([\\*_])/g, "\\$1")}*`, "");
        if (r.note) lines.push(r.note.replace(/\n/g, "  \n"), ""); // two spaces keep a line break in Markdown
        // Tags as #tags, which Obsidian and other notes apps read; spaces become hyphens, since a tag can't have one.
        if (tagsOf(r).length) lines.push(tagsOf(r).map((t) => `#${t.replace(/\s+/g, "-").replace(/[#,]/g, "")}`).join(" "), "");
      }
    }
    return lines.join("\n");
  }

  const save = (name, type, text) => saveBlob(name, new Blob([text], { type }));

  const shownCount = (list) => list.reduce((k, p) => k + p.marks.length, 0);

  // Every format exports what the page shows: everything, or the search results.
  const EXPORTS = {
    async copy(list) {
      const { toHtml, toText } = globalThis.MiarExport;
      const what = plural(shownCount(list), "highlight", "highlights");
      try {
        // Formatted text keeps headings, links and quotes when pasted into a document or email.
        if (typeof ClipboardItem === "function") {
          await navigator.clipboard.write([new ClipboardItem({
            "text/html": new Blob([toHtml(list, today())], { type: "text/html" }),
            "text/plain": new Blob([toText(list, today()).replace(/^\uFEFF/, "")], { type: "text/plain" }),
          })]);
        } else {
          await navigator.clipboard.writeText(toText(list, today()).replace(/^\uFEFF/, ""));
        }
        status(`Copied ${what}. Paste them into a document or an email.`);
      } catch {
        status("Couldn't copy to the clipboard. Use Word document or Plain text instead.");
      }
    },
    docx(list) {
      saveBlob(`highlights-${today()}.docx`, globalThis.MiarExport.toDocx(list, today()));
      status(`Downloaded ${plural(shownCount(list), "highlight", "highlights")} as a Word document.`);
    },
    pdf(list) {
      // The print stylesheet in highlights.css hides the buttons; the title becomes the PDF's file name.
      const title = document.title;
      $("print-note").textContent = `Exported from Marxists Internet Archive Reader on ${today()}.`;
      document.title = `Highlights ${today()}`;
      window.addEventListener("afterprint", () => { document.title = title; }, { once: true });
      window.print();
      status(`Opened the print window for ${plural(shownCount(list), "highlight", "highlights")}. Choose "Save as PDF" there to get a PDF file.`);
    },
    txt(list) {
      save(`highlights-${today()}.txt`, "text/plain;charset=utf-8", globalThis.MiarExport.toText(list, today()));
      status(`Downloaded ${plural(shownCount(list), "highlight", "highlights")} as plain text.`);
    },
    ris(list) {
      save(`highlights-${today()}.ris`, "application/x-research-info-systems;charset=utf-8", globalThis.MiarExport.toRis(list, today()));
      status(`Downloaded ${plural(shownCount(list), "highlight", "highlights")} from ${plural(list.length, "text", "texts")} for Zotero. In Zotero, choose File, then Import, and pick the .ris file. Each text becomes an item with its highlights as notes.`);
    },
    md(list) {
      save(`highlights-${today()}.md`, "text/markdown;charset=utf-8", toMarkdown(list));
      status(`Downloaded ${plural(shownCount(list), "highlight", "highlights")} as Markdown.`);
    },
  };

  function saveBlob(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // The Export and Backup menus: a button that opens a list of choices, each with a line saying what it does.
  // Choosing closes the menu; arrow keys move through it; Escape or a click elsewhere closes it.
  const menus = [...document.querySelectorAll(".menu-wrap")].map((wrap) => ({
    wrap, btn: wrap.querySelector("[aria-haspopup]"), list: wrap.querySelector("[role=menu]"),
  }));
  function toggleMenu(m, open) {
    for (const other of menus) if (other !== m && !other.list.hidden) toggleMenu(other, false);
    m.list.hidden = !open;
    m.btn.setAttribute("aria-expanded", String(open));
    if (open) m.list.querySelector("button:not(:disabled)")?.focus();
  }
  for (const m of menus) {
    m.btn.addEventListener("click", () => toggleMenu(m, m.list.hidden));
    m.list.addEventListener("click", (e) => { if (e.target.closest("button:not(:disabled)")) toggleMenu(m, false); });
    m.list.addEventListener("keydown", (e) => {
      const items = [...m.list.querySelectorAll("button:not(:disabled)")];
      const i = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
      }
    });
  }
  document.addEventListener("keydown", (e) => {
    const open = menus.find((m) => !m.list.hidden);
    if (e.key === "Escape" && open) { toggleMenu(open, false); open.btn.focus(); }
  });
  document.addEventListener("click", (e) => {
    for (const m of menus) if (!m.list.hidden && !m.wrap.contains(e.target)) toggleMenu(m, false);
  });
  $("export-menu").addEventListener("click", (e) => {
    const kind = e.target.closest("[data-export]")?.dataset.export;
    if (kind) EXPORTS[kind](forExport(shown()));
  });

  // A backup always has everything, whatever the search shows.
  $("backup").addEventListener("click", async () => {
    const all = (await api.storage.local.get(null)) || {};
    const highlights = Object.fromEntries(Object.entries(all).filter(([k, v]) => k.startsWith(PREFIX) && Array.isArray(v) && v.length));
    const data = { format: FORMAT, version: 1, exported: new Date().toISOString(), highlights };
    if (Object.keys(colorNames).length) data.colors = colorNames;
    if (Object.keys(layout.names).length || Object.keys(layout.works).length || layout.separate.length) data.layout = layout;
    const name = `mia-reader-backup-${today()}.json`;
    save(name, "application/json", JSON.stringify(data, null, 1));
    status(`Saved ${name} to your downloads, with ${plural(total(), "highlight", "highlights")}. To restore them, choose Backup, then Restore from a backup file.`);
  });

  $("import-btn").addEventListener("click", () => $("import").click());
  $("import").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // so choosing the same file again still fires
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch { data = null; }
    if (data?.format !== FORMAT || typeof data.highlights !== "object" || !data.highlights) {
      status("That file isn't a highlights backup from this extension.");
      return;
    }
    // Add what isn't here yet; a highlight counts as here if its id, or its text and position, match.
    const cur = (await api.storage.local.get(null)) || {};
    const write = {};
    let added = 0;
    let skipped = 0;
    for (const [key, list] of Object.entries(data.highlights)) {
      if (!key.startsWith(PREFIX) || !Array.isArray(list)) continue;
      const next = Array.isArray(cur[key]) ? [...cur[key]] : [];
      for (const r of list) {
        if (!r || typeof r.exact !== "string" || !r.exact.trim()) continue;
        const dup = next.some((x) => (r.id && x.id === r.id) || (x.exact === r.exact && x.start === r.start));
        if (dup) { skipped += 1; continue; }
        next.push({ ...r, id: r.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6) });
        added += 1;
      }
      if (next.length !== (cur[key]?.length || 0)) write[key] = next;
    }
    // Colour names from the backup fill in colours that have no name here; names already set stay.
    const names = { ...readColorNames(data.colors), ...readColorNames(cur[COLOR_NAMES_KEY]) };
    if (JSON.stringify(names) !== JSON.stringify(readColorNames(cur[COLOR_NAMES_KEY]))) write[COLOR_NAMES_KEY] = names;
    // Names for works and texts, and chapters shown separately, likewise: what is set here stays.
    const here = readLayout(cur[LAYOUT_KEY]);
    const theirs = readLayout(data.layout);
    const merged = {
      names: { ...theirs.names, ...here.names },
      works: { ...theirs.works, ...here.works },
      separate: [...new Set([...here.separate, ...theirs.separate])],
    };
    if (JSON.stringify(merged) !== JSON.stringify(here)) write[LAYOUT_KEY] = merged;
    if (Object.keys(write).length) await api.storage.local.set(write);
    status(`Restored ${plural(added, "highlight", "highlights")} from the backup file${skipped ? `, ${skipped} ${skipped === 1 ? "was" : "were"} already here` : ""}.`);
  });

  /* ---------- Wiring ---------- */

  // In the rename and colour-name dialogs only Save submits, so Enter in the text box saves. The other
  // buttons close the dialog with their own answer.
  document.addEventListener("click", (e) => {
    const b = e.target.closest("dialog button[data-close]");
    if (b) b.closest("dialog").close(b.dataset.close);
  });

  $("search").addEventListener("input", (e) => {
    query = e.target.value;
    render();
  });
  // Highlights made or removed in other tabs, and theme changes, show up here straight away.
  api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && Object.keys(changes).some((k) => k.startsWith(PREFIX) || k === "theme" || k === COLOR_NAMES_KEY || k === LAYOUT_KEY)) load();
  });
  darkQuery.addEventListener("change", load);
  load();
})();
