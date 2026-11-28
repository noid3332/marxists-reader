// The highlights page: every saved highlight, grouped by work, with search, delete (confirmed, with undo),
// export (copy, Word, PDF, plain text, Markdown; see highlights-export.js), and backup/import as JSON.
// Everything stays in the browser's extension storage.
(() => {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  const PREFIX = "marks:"; // reader.js saves each page's highlights under "marks:<host><path>"
  const FORMAT = "mia-reader-highlights";
  const THEMES = ["light", "sepia", "dark"];
  const $ = (id) => document.getElementById(id);
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  let pages = []; // { key, url, title, marks, latest }
  let query = "";
  let undo = null; // { key, recs } from the last delete

  /* ---------- Loading ---------- */

  async function load() {
    const all = (await api.storage.local.get(null)) || {};
    applyTheme(all.theme);
    pages = Object.entries(all)
      .filter(([key, list]) => key.startsWith(PREFIX) && Array.isArray(list))
      .map(([key, list]) => {
        const marks = list.filter((r) => r && typeof r.exact === "string" && r.exact.trim());
        marks.sort((a, b) => (a.start ?? 0) - (b.start ?? 0)); // reading order
        const meta = [...marks].sort((a, b) => (b.created ?? 0) - (a.created ?? 0)).find((r) => r.title) || {};
        return {
          key,
          marks,
          title: meta.title || fallbackTitle(key),
          url: meta.url || fallbackUrl(key),
          latest: Math.max(0, ...marks.map((r) => r.created || 0)),
        };
      })
      .filter((p) => p.marks.length)
      .sort((a, b) => b.latest - a.latest); // most recently highlighted first
    render();
  }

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

  // Pages and highlights matching the search; a match on the title keeps all of that work's highlights.
  function shown() {
    const q = query.trim().toLowerCase();
    if (!q) return pages;
    return pages
      .map((p) => (p.title.toLowerCase().includes(q) ? p : { ...p, marks: p.marks.filter((r) => squash(r.exact).toLowerCase().includes(q)) }))
      .filter((p) => p.marks.length);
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
    const list = shown();
    const n = total();
    const visible = list.reduce((k, p) => k + p.marks.length, 0);
    $("summary").textContent = !n
      ? ""
      : query.trim()
        ? `Showing ${visible} of ${plural(n, "highlight", "highlights")}`
        : `${plural(n, "highlight", "highlights")} in ${plural(pages.length, "text", "texts")}`;
    $("export-btn").disabled = !visible;
    $("backup").disabled = !n;

    const main = $("list");
    if (!n) {
      main.replaceChildren(el("p", { class: "empty", text: "No highlights yet. On any text on marxists.org, select a passage and click Highlight, or press Alt+M (Option+M on a Mac)." }));
      return;
    }
    if (!list.length) {
      main.replaceChildren(el("p", { class: "empty", text: "No highlights match your search." }));
      return;
    }
    main.replaceChildren(...list.map(renderWork));
  }

  function renderWork(p) {
    return el("section", { class: "work", "data-key": p.key },
      el("div", { class: "work-head" },
        el("div", {},
          el("h2", { dir: "auto" }, el("a", { href: p.url, text: p.title })),
          el("p", { class: "work-url", text: p.url })),
        el("button", {
          type: "button", class: "work-delete", text: "Delete all", title: "Delete every highlight from this text",
          onclick: async () => {
            const n = p.marks.length;
            const ok = await confirmDelete({
              title: n === 1 ? "Delete the highlight from this text?" : `Delete all ${n} highlights from this text?`,
              body: `From “${p.title}”. ${n === 1 ? "It" : "They"} will also disappear from the text itself. You can undo this straight after.`,
              button: n === 1 ? "Delete" : `Delete ${n} highlights`,
            });
            if (ok) remove(p.key, p.marks.map((r) => r.id));
          },
        })),
      el("ol", { class: "quotes" }, ...p.marks.map((r) => renderQuote(p, r))));
  }

  function renderQuote(p, r) {
    const meta = el("div", { class: "meta" });
    if (r.created) meta.append(el("time", { datetime: new Date(r.created).toISOString(), text: new Date(r.created).toLocaleDateString() }));
    if (r.missing) meta.append(el("span", { class: "missing", text: "Not found on the page any more", title: "The page changed since this was highlighted, so it can't be shown there" }));
    meta.append(
      el("a", { href: fragmentUrl(p.url, r.exact), text: "Open in text" }),
      el("button", {
        type: "button", text: "Delete",
        onclick: async () => {
          const ok = await confirmDelete({
            title: "Delete this highlight?",
            quote: squash(r.exact),
            body: "It will also disappear from the text itself. You can undo this straight after.",
          });
          if (ok) remove(p.key, [r.id]);
        },
      }));
    return el("li", { class: "quote" }, el("blockquote", { dir: "auto", text: squash(r.exact) }), meta);
  }

  // A link that scrolls to the passage and marks it, in browsers that support text fragments (Chrome, Edge,
  // Safari). Elsewhere it just opens the page. Long passages are matched by their first and last words.
  function fragmentUrl(url, exact) {
    const enc = (s) => encodeURIComponent(s).replace(/-/g, "%2D");
    const text = squash(exact);
    const words = text.split(" ");
    let directive;
    if (text.length <= 80) directive = enc(text);
    else if (words.length >= 8) directive = `${enc(words.slice(0, 4).join(" "))},${enc(words.slice(-4).join(" "))}`;
    else directive = `${enc(text.slice(0, 20))},${enc(text.slice(-20))}`; // few spaces: Chinese, Japanese, Korean
    return `${url}#:~:text=${directive}`;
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
  function confirmDelete({ title, body, quote = null, button = "Delete" }) {
    const d = $("confirm");
    $("confirm-title").textContent = title;
    $("confirm-body").textContent = body;
    $("confirm-quote").textContent = quote || "";
    $("confirm-quote").hidden = !quote;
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
    for (const p of list) {
      lines.push(`## [${md(p.title)}](${p.url.replace(/\)/g, "%29")})`, "");
      for (const r of p.marks) lines.push(`> ${squash(r.exact)}`, "");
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

  const menu = $("export-menu");
  const menuBtn = $("export-btn");
  function toggleMenu(open) {
    menu.hidden = !open;
    menuBtn.setAttribute("aria-expanded", String(open));
    if (open) menu.querySelector("button")?.focus();
  }
  menuBtn.addEventListener("click", () => toggleMenu(menu.hidden));
  menu.addEventListener("click", (e) => {
    const kind = e.target.closest("[data-export]")?.dataset.export;
    if (!kind) return;
    toggleMenu(false);
    EXPORTS[kind](shown());
  });
  // Arrow keys move through the menu; Escape or a click elsewhere closes it.
  menu.addEventListener("keydown", (e) => {
    const items = [...menu.querySelectorAll("button")];
    const i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
    }
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) { toggleMenu(false); menuBtn.focus(); } });
  document.addEventListener("click", (e) => { if (!menu.hidden && !e.target.closest(".export")) toggleMenu(false); });

  // A backup always has everything, whatever the search shows.
  $("backup").addEventListener("click", async () => {
    const all = (await api.storage.local.get(null)) || {};
    const highlights = Object.fromEntries(Object.entries(all).filter(([k, v]) => k.startsWith(PREFIX) && Array.isArray(v) && v.length));
    const data = { format: FORMAT, version: 1, exported: new Date().toISOString(), highlights };
    save(`highlights-backup-${today()}.json`, "application/json", JSON.stringify(data, null, 1));
    status(`Backed up ${plural(total(), "highlight", "highlights")}. Import the file here to restore them.`);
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
    if (Object.keys(write).length) await api.storage.local.set(write);
    status(`Imported ${plural(added, "highlight", "highlights")}${skipped ? `, ${skipped} ${skipped === 1 ? "was" : "were"} already here` : ""}.`);
  });

  /* ---------- Wiring ---------- */

  $("search").addEventListener("input", (e) => {
    query = e.target.value;
    render();
  });
  // Highlights made or removed in other tabs, and theme changes, show up here straight away.
  api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && Object.keys(changes).some((k) => k.startsWith(PREFIX) || k === "theme")) load();
  });
  darkQuery.addEventListener("change", load);
  load();
})();
