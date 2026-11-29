(() => {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  const root = document.documentElement;
  if (!root) return;

  // theme null = follow the system
  // markColor: the colour Alt+M and the toolbar button use, which is the last one picked.
  // markedBefore: you have highlighted something, so the highlight panel keeps its instructions folded away.
  const DEFAULTS = { enabled: true, size: 19, width: "medium", theme: null, collapsed: false, markColor: "yellow", markedBefore: false };
  const THEMES = ["light", "sepia", "dark"];
  const SIZES = [14, 16, 19, 22, 25, 28, 32]; // A−/A+ steps in px
  const SIZE_LIMITS = [10, 48]; // allowed range when typing a size
  // Fixed widths in px, independent of text size. px: null = full width.
  const WIDTHS = [
    { id: "narrow", label: "Narrow", px: 640, bar: 22 },
    { id: "medium", label: "Medium", px: 780, bar: 30 },
    { id: "wide", label: "Wide", px: 960, bar: 38 },
    { id: "full", label: "Full", px: null, bar: 48 },
  ];
  // Footnote markers: "1", "[1]", "(12)", "*", "†", "a", plus full-width brackets "［1］" "〔1〕",
  // circled numbers "①" (common in Chinese texts), and Arabic-Indic / Persian digits "٣" "۳".
  const REF_TEXT = /^\s*[\[(［（〔【]?\s*(\d{1,3}|[٠-٩]{1,3}|[۰-۹]{1,3}|[①-⑳]|[*†‡§]{1,3}|[a-z])\s*[\])］）〕】]?\s*$/i;
  // Article detection: enough paragraphs of prose that aren't mostly links.
  const ARTICLE = { minParaChars: 80, maxLinkRatio: 0.4, minParas: 3, minProse: 1000 };
  // Highlight steps for the "you were here" flash, strongest first (styled in reader.css).
  const PLACE_STEPS = ["miar-place-1", "miar-place-2", "miar-place-3", "miar-place-4"];

  // Saved highlights: drawn with the Highlight API (styled in reader.css), so the page's own markup is never changed.
  // One highlight per colour, named "miar-mark-<colour>". highlights.js and highlights-export.js keep the same list.
  const MARK = "miar-mark";
  const COLORS = [
    { id: "yellow", label: "Yellow" },
    { id: "green", label: "Green" },
    { id: "orange", label: "Orange" },
    { id: "pink", label: "Pink" },
    { id: "purple", label: "Purple" },
  ];
  const COLOR_IDS = COLORS.map((c) => c.id);
  const colorOf = (rec) => (COLOR_IDS.includes(rec?.color) ? rec.color : "yellow"); // older highlights have none
  const CAN_MARK = !!(window.CSS?.highlights && typeof Highlight === "function");
  const MARK_CONTEXT = 32; // characters kept on each side, to find the passage again if the page changes
  const NOTED = "miar-noted"; // a second highlight over highlights that have a note: a dotted underline
  const NOTE_MAX = 5000; // characters in a note
  // Tags: short labels on a highlight, typed with commas between them. Same rules in highlights.js.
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
  const SKIP_TEXT = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA)$/;

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || "");
  const SHORTCUT_LABEL = isMac ? "⌥R" : "Alt+R";
  const MARK_SHORTCUT = isMac ? "⌥M" : "Alt+M";
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  let settings = { ...DEFAULTS };
  let sheets = [];
  let ui = null;
  let activeRef = null;
  let flashTimers = [];
  const notes = new WeakMap(); // footnote link -> note element

  // Hide the page until we know whether it's an article (removed in init, or after 2s at worst).
  root.classList.add("miar-pending");
  setTimeout(() => root.classList.remove("miar-pending"), 2000);

  const ready = new Promise((resolve) => {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", resolve, { once: true });
    } else {
      resolve();
    }
  });

  const loaded = Promise.resolve()
    .then(() => api?.storage?.local.get(DEFAULTS))
    .then((stored) => {
      settings = { ...DEFAULTS, ...(stored || {}) };
      // Clean up values saved by older versions.
      if (!THEMES.includes(settings.theme)) settings.theme = null;
      settings.size = clampSize(settings.size);
      if (!WIDTHS.some((w) => w.id === settings.width)) settings.width = DEFAULTS.width;
      if (!COLOR_IDS.includes(settings.markColor)) settings.markColor = DEFAULTS.markColor;
    })
    .catch(() => {});

  Promise.all([ready, loaded])
    .then(init)
    .finally(() => root.classList.remove("miar-pending"));

  function save() {
    Promise.resolve()
      .then(() => api?.storage?.local.set(settings))
      .catch(() => {});
  }

  // "Open in text" on the highlights page links to #miar-mark-<id>: the reader comes on for this page (the
  // saved on/off setting is left alone) and goes to that highlight once it is placed.
  const LINKED_MARK = /^#miar-mark-([a-z0-9]+)$/i.exec(location.hash)?.[1] || null;

  function init() {
    if (!document.body || document.getElementById("miar-host")) return;
    if (LINKED_MARK && CAN_MARK) settings.enabled = true;
    // Library and index pages stay untouched, apart from a small standby pill, unless a highlight on
    // the page was asked for (the reader must have been used here to make it).
    if (!isArticle() && !LINKED_MARK) {
      buildStandby();
      return;
    }
    startReader();
  }

  function startReader() {
    document.getElementById("miar-standby")?.remove();
    sheets = pageStyleSheets();
    detectDirection();
    tidyLegacyMarkup();
    markFootnotes();
    ui = buildUi(collectContents());
    showToolColor();
    apply();
    jumpToOwnAnchor();
    if (CAN_MARK) startMarks();
    startPlace();

    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", () => { hidePop(); hideMarkMenu(); hideNotePop(); });
    darkQuery.addEventListener("change", () => { if (!settings.theme) apply(); });
    onScroll();
  }

  function onKey(e) {
    if (e.key === "Escape") {
      hidePop();
      closeMenus();
      hideMarkMenu();
      hideNotePop();
      hideResume();
      return;
    }
    // Alt+M (Option+M on Mac): highlight the selected text, or remove the highlight it sits in.
    if (CAN_MARK && settings.enabled && e.code === "KeyM" && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !isEditable(e.composedPath()[0])) {
      e.preventDefault();
      const state = selectionState() || (markState?.source === "click" ? markState : null);
      if (state) actOnMark(state);
      return;
    }
    // Alt+R (Option+R on Mac). e.code is the physical key, so it works on any layout,
    // and on Mac it ignores the "®" that Option+R would type.
    if (e.code === "KeyR" && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !isEditable(e.composedPath()[0])) {
      e.preventDefault();
      relayout(() => { settings.enabled = !settings.enabled; }, { highlight: true });
    }
  }

  function isEditable(el) {
    return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ""));
  }

  /* ---------- Article detection ---------- */

  // Text length where each Chinese, Japanese or Korean character counts three times,
  // since one such character carries roughly as much text as a short Latin word.
  const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/g;
  function textWeight(s) {
    const t = s.replace(/\s+/g, " ").trim();
    return t.length + (t.match(CJK)?.length || 0) * 2;
  }

  // MIA names section, author and table-of-contents pages index.htm(l). Those need much stronger
  // evidence before the reader turns on, since many carry descriptive paragraphs between the links.
  function isIndexUrl() {
    return /(^|\/)(index\.html?)?$/i.test(location.pathname);
  }

  function isArticle() {
    let prose = 0;
    let paras = 0;
    for (const el of document.body.querySelectorAll("p, dd, blockquote")) {
      const len = textWeight(el.textContent);
      if (len < ARTICLE.minParaChars) continue;
      let linkLen = 0;
      el.querySelectorAll("a").forEach((a) => { linkLen += textWeight(a.textContent); });
      if (linkLen / len > ARTICLE.maxLinkRatio) continue;
      prose += len;
      paras += 1;
    }
    const bodyLen = textWeight(document.body.textContent);
    let bodyLinks = 0;
    document.body.querySelectorAll("a").forEach((a) => { bodyLinks += textWeight(a.textContent); });
    const linkRatio = bodyLinks / Math.max(bodyLen, 1);
    const indexUrl = isIndexUrl();

    let article;
    let reason;
    if (indexUrl) {
      article = paras >= 8 && prose >= 6000 && linkRatio < 0.08;
      reason = article ? "index URL, but long prose with few links" : "index URL";
    } else if (paras >= ARTICLE.minParas && prose >= ARTICLE.minProse && linkRatio < 0.5) {
      article = true;
      reason = "enough prose paragraphs";
    } else if (bodyLen > 2500 && linkRatio < 0.15) {
      article = true; // older pages that use <br> instead of <p>
      reason = "long text without paragraphs";
    } else {
      article = false;
      reason = linkRatio >= 0.5 ? "mostly links" : "not enough prose";
    }

    // Recorded on every page so the test suite can show why a page was or wasn't treated as an article.
    root.dataset.miarStats = JSON.stringify({ article, reason, paras, prose, bodyLen, linkRatio: Math.round(linkRatio * 100) / 100, indexUrl });
    return article;
  }

  /* ---------- Settings ---------- */

  function clampSize(px) {
    const n = Math.round(Number(px));
    if (!Number.isFinite(n)) return DEFAULTS.size;
    return Math.min(SIZE_LIMITS[1], Math.max(SIZE_LIMITS[0], n));
  }

  // A−/A+ jump to the next preset, also from a typed value like 20 (→ 22 or 19).
  function stepSize(dir) {
    const next = dir > 0
      ? SIZES.find((s) => s > settings.size)
      : [...SIZES].reverse().find((s) => s < settings.size);
    if (next) settings.size = next;
  }

  function currentWidth() {
    return WIDTHS.find((w) => w.id === settings.width) ?? WIDTHS[1];
  }

  function effectiveTheme() {
    return settings.theme ?? (darkQuery.matches ? "dark" : "light");
  }

  // Read the text direction while MIA's stylesheets are still on, so RTL survives switching them off.
  function detectDirection() {
    if (root.getAttribute("dir") || document.body.getAttribute("dir")) return; // declared in the HTML
    const sample = [...document.body.querySelectorAll("p")].find((p) => p.textContent.trim().length > 80) || document.body;
    if (getComputedStyle(sample).direction === "rtl") root.dataset.miarDir = "rtl";
  }

  // The page's own <link rel="stylesheet"> and <style> elements. Most MIA pages have no scripts, so the
  // page can be ready before its CSS file arrives; a stylesheet still loading is switched to the right
  // state the moment it lands. Disabling a <style> sheet also disables the files it @imports.
  function pageStyleSheets() {
    const els = [...document.querySelectorAll('link[rel~="stylesheet" i], style')];
    for (const el of els) {
      if (el.tagName === "LINK") el.addEventListener("load", () => setSheet(el), { once: true });
    }
    return els;
  }

  function setSheet(el) {
    if (el.sheet) el.sheet.disabled = settings.enabled;
  }

  function apply() {
    const theme = effectiveTheme();
    const width = currentWidth();
    root.classList.toggle("miar", settings.enabled);
    root.dataset.miarTheme = theme;
    root.style.setProperty("--miar-size", settings.size + "px");
    root.style.setProperty("--miar-width", width.px ? width.px + "px" : "none");
    sheets.forEach(setSheet);

    if (!ui) return;
    ui.bar.classList.toggle("off", !settings.enabled);
    ui.bar.classList.toggle("collapsed", settings.collapsed);
    ui.collapseBtn.setAttribute("aria-expanded", String(!settings.collapsed));
    const state = settings.enabled ? "on" : "off";
    ui.collapseBtn.title = settings.collapsed ? `Show reading toolbar (Reader is ${state})` : "Hide toolbar";
    ui.collapseBtn.setAttribute("aria-label", settings.collapsed ? `Show reading toolbar, Reader is ${state}` : "Hide reading toolbar");
    ui.progress.hidden = !settings.enabled;
    ui.themeBtn.textContent = theme[0].toUpperCase() + theme.slice(1);
    ui.sizeLabel.textContent = settings.size;
    ui.smallerBtn.disabled = !SIZES.some((s) => s < settings.size);
    ui.biggerBtn.disabled = !SIZES.some((s) => s > settings.size);
    ui.widthOptions.forEach((b) => {
      b.setAttribute("aria-checked", String(b.dataset.value === width.id));
    });
    ui.switchBtn.setAttribute("aria-checked", String(settings.enabled));
    if (!settings.enabled || settings.collapsed) {
      hidePop();
      closeMenus();
    }
    if (!settings.enabled) {
      hideMarkMenu();
      hideResume();
    }
  }

  /* ---------- Keeping your place across layout changes ---------- */

  // Change a setting that reflows the text, then scroll so the word you were reading stays put.
  function relayout(change, { highlight = false } = {}) {
    const anchor = captureAnchor();
    hideMarkMenu(); // the text is about to move
    change();
    apply();
    save();
    if (!anchor) return;
    const rect = anchor.mark.getClientRects()[0] || anchor.mark.getBoundingClientRect(); // forces the new layout
    window.scrollBy({ top: rect.top - anchor.top, left: 0, behavior: "instant" });
    if (highlight && anchor.sentence) flash(anchor.sentence);
  }

  function caretAt(x, y) {
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      return p && { node: p.offsetNode, offset: p.offset };
    }
    if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(x, y);
      return r && { node: r.startContainer, offset: r.startOffset };
    }
    return null;
  }

  // The word about a third of the way down the screen, plus the sentence around it.
  function captureAnchor() {
    if (window.scrollY < 40) return null; // at the top there's nothing to lose
    const b = document.body.getBoundingClientRect();
    const x = (Math.max(b.left, 0) + Math.min(b.right, window.innerWidth)) / 2;
    for (const f of [0.33, 0.4, 0.26, 0.5, 0.2]) {
      const c = caretAt(x, window.innerHeight * f);
      const node = c?.node;
      if (!node || node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
      if (node.getRootNode() !== document || !document.body.contains(node)) continue;
      const off = Math.max(0, Math.min(c.offset, node.length - 1));
      const mark = document.createRange();
      mark.setStart(node, off);
      mark.setEnd(node, off + 1);
      const rect = mark.getClientRects()[0] || mark.getBoundingClientRect();
      return { mark, top: rect.top, sentence: sentenceRange(node, off) };
    }
    return null;
  }

  function sentenceRange(node, off) {
    const block = node.parentElement?.closest("p, li, dd, dt, blockquote, td, h1, h2, h3, h4, h5, h6") || node.parentElement;
    if (!block) return null;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const parts = [];
    let full = "";
    let pos = -1;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n === node) pos = full.length + off;
      parts.push([n, full.length]);
      full += n.data;
    }
    if (pos < 0) return null;

    let start = 0;
    let end = full.length;
    try {
      // Language-aware sentence splitting, built into the browser.
      const seg = new Intl.Segmenter(root.lang || undefined, { granularity: "sentence" });
      const s = seg.segment(full).containing(pos);
      if (s) { start = s.index; end = s.index + s.segment.length; }
    } catch { /* no Segmenter or bad lang tag: highlight the whole block */ }
    while (start < end && /\s/.test(full[start])) start += 1;
    while (end > start && /\s/.test(full[end - 1])) end -= 1;
    if (end <= start) return null;

    const at = (i, isEnd) => {
      for (const [n, base] of parts) {
        if (isEnd ? i <= base + n.length : i < base + n.length) return [n, i - base];
      }
      const [n] = parts[parts.length - 1];
      return [n, n.length];
    };
    const r = document.createRange();
    r.setStart(...at(start, false));
    r.setEnd(...at(end, true));
    return r;
  }

  // Briefly highlight the sentence, then fade it out in a few cheap steps.
  function flash(range) {
    flashTimers.forEach(clearTimeout);
    flashTimers = [];
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Lets the test suite see that the flash happened; removed when it ends.
    const hasApi = !!(window.CSS?.highlights && typeof Highlight === "function");
    root.dataset.miarFlash = hasApi ? "sentence" : "marker";
    flashTimers.push(setTimeout(() => { delete root.dataset.miarFlash; }, reduced ? 1300 : 1400));

    if (window.CSS?.highlights && typeof Highlight === "function") {
      const show = (name) => {
        PLACE_STEPS.forEach((n) => CSS.highlights.delete(n));
        if (name) CSS.highlights.set(name, new Highlight(range));
      };
      show(PLACE_STEPS[0]);
      let t = reduced ? 1200 : 900;
      if (!reduced) {
        for (const name of PLACE_STEPS.slice(1)) {
          flashTimers.push(setTimeout(() => show(name), t));
          t += 90;
        }
      }
      flashTimers.push(setTimeout(() => show(null), t));
      return;
    }

    // Older browsers: a short bar in the margin next to the sentence.
    if (!ui) return;
    const rect = range.getBoundingClientRect();
    const body = document.body.getBoundingClientRect();
    const padLeft = parseFloat(getComputedStyle(document.body).paddingLeft) || 0;
    const m = ui.marker;
    m.style.left = Math.max(4, body.left + padLeft - 14) + window.scrollX + "px";
    m.style.top = rect.top + window.scrollY + "px";
    m.style.height = Math.max(rect.height, 12) + "px";
    m.classList.add("on");
    flashTimers.push(setTimeout(() => m.classList.remove("on"), reduced ? 1200 : 900));
  }

  /* ---------- Highlights ---------- */

  // Each saved highlight keeps its text, a little text on either side, and its character offset in
  // the page. Finding it again tries the offset first, then the text with the best matching context,
  // then the same with whitespace collapsed. One that can't be found stays saved but isn't drawn.
  let marks = []; // { start, end, range, rec } for highlights found on this page
  let orphans = []; // saved records that could not be placed
  let model = null; // the page text, see buildModel
  let markState = null; // what the floating button acts on: { source, start, end, remove }
  let pointerDown = false;
  let selTimer = 0;
  let lastPointer = null; // where the pointer was last released, so the menu can open there
  let markAnchor = null; // { top, bottom, x } in page coordinates: the line the menu sits above, to place it again when it grows
  let noteTimer = 0; // a note is saved shortly after you stop typing
  // The last few lists this tab saved, to tell its own saves from other tabs' when storage reports a change.
  // A note is saved while you type, so the report of one save can arrive after the next save has started.
  let ownWrites = [];
  // Chrome gives stored objects back with their keys sorted, so lists are compared with sorted keys.
  const canonical = (list) => JSON.stringify(list.map((r) => (r && typeof r === "object" ? Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : r)));
  let colorNames = {}; // names given to colours on the highlights page, e.g. { purple: "Definition" }

  const COLOR_NAMES_KEY = "markColors";
  const colorName = (id) => colorNames[id] || COLORS.find((c) => c.id === id).label;
  const readColorNames = (v) => (v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k, n]) => COLOR_IDS.includes(k) && typeof n === "string" && n.trim()).map(([k, n]) => [k, n.trim()])) : {});

  // MIA has one text per URL, so the protocol, "www.", the hash and a trailing index.htm don't matter.
  function pageKey(kind) {
    const host = location.hostname.replace(/^www\./, "");
    const path = location.pathname.replace(/\/index\.html?$/i, "/");
    return `${kind}:${host}${path}`;
  }

  function startMarks() {
    const key = pageKey("marks");
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("pointerdown", (e) => { if (!e.composedPath().includes(ui.mark)) pointerDown = true; }, true);
    const release = (e) => {
      lastPointer = { x: e.clientX, y: e.clientY, time: Date.now() };
      if (pointerDown) { pointerDown = false; onSelectionChange(); }
    };
    document.addEventListener("pointerup", release, true);
    document.addEventListener("mousemove", onMarkHover, { passive: true });
    root.addEventListener("mouseleave", hideNotePop);
    window.addEventListener("scroll", () => { if (!ui.notePop.hidden || hoverMark) hideNotePop(); }, { passive: true });
    // A selection made or changed with the keyboard shouldn't open the menu at an old pointer position.
    document.addEventListener("keydown", () => { lastPointer = null; }, true);
    document.addEventListener("pointercancel", release, true);

    Promise.resolve()
      .then(() => api?.storage?.local.get([key, COLOR_NAMES_KEY]))
      .then((stored) => {
        colorNames = readColorNames(stored?.[COLOR_NAMES_KEY]);
        labelSwatches();
        const list = Array.isArray(stored?.[key]) ? stored[key] : [];
        ownWrites = [canonical(list)];
        placeMarks(list, { refresh: true });
        goToLinkedMark();
      })
      .catch(() => placeMarks([]));

    // Another tab with the same page changed its highlights, or colours were named on the highlights page.
    api?.storage?.onChanged?.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes[COLOR_NAMES_KEY]) {
        colorNames = readColorNames(changes[COLOR_NAMES_KEY].newValue);
        labelSwatches();
      }
      if (!changes[key]) return;
      const list = Array.isArray(changes[key].newValue) ? changes[key].newValue : [];
      const text = canonical(list);
      if (ownWrites.includes(text)) return; // this tab's own save coming back
      ownWrites = [text];
      hideMarkMenu();
      placeMarks(list);
    });
  }

  // Glide to the highlight the address asked for, flash it, and take the id out of the address so a
  // reload doesn't jump there again.
  function goToLinkedMark() {
    if (!LINKED_MARK) return;
    const m = marks.find((x) => x.rec.id === LINKED_MARK);
    history.replaceState(history.state, "", location.pathname + location.search);
    if (!m) return; // not found on the page any more; the text fragment in the link may still find it
    // Found: hide the browser's own text-fragment highlight, which would otherwise cover this highlight's
    // colour (and any change to it) until the next click.
    root.classList.add("miar-linked");
    requestAnimationFrame(() => glideTo(m.range, { at: 0.3, done: () => flash(m.range) }));
  }

  function storeMarks() {
    const key = pageKey("marks");
    const list = [...marks.map((m) => m.rec), ...orphans];
    ownWrites = [...ownWrites.slice(-4), canonical(list)];
    Promise.resolve()
      .then(() => (list.length ? api?.storage?.local.set({ [key]: list }) : api?.storage?.local.remove(key)))
      .catch(() => {});
  }

  // All text in the body except scripts, styles and the reader's own elements, as one string,
  // with the text nodes and where each one starts in it.
  function buildModel() {
    const parts = [];
    const bases = [];
    const index = new Map();
    let text = "";
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        if (n.nodeType === Node.TEXT_NODE) return n.length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        if (SKIP_TEXT.test(n.tagName) || n.id === "miar-host" || n.id === "miar-standby") return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      },
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      index.set(n, text.length);
      parts.push(n);
      bases.push(text.length);
      text += n.data;
    }
    return { parts, bases, index, text, collapsed: null };
  }

  function pageText() {
    if (!model || (model.parts.length && !model.parts[0].isConnected)) model = buildModel();
    return model;
  }

  // A DOM boundary point as an offset in the page text.
  function textOffset(container, offset) {
    const m = pageText();
    if (container.nodeType === Node.TEXT_NODE) {
      const base = m.index.get(container);
      if (base !== undefined) return base + Math.min(offset, container.length);
    }
    // Otherwise: where the first text node at or after the boundary starts.
    const point = document.createRange();
    point.setStart(container, offset);
    let lo = 0;
    let hi = m.parts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (point.comparePoint(m.parts[mid], 0) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo < m.parts.length ? m.bases[lo] : m.text.length;
  }

  // Offsets in the page text back to a DOM Range.
  function rangeFor(start, end) {
    const m = pageText();
    if (!m.parts.length) return null;
    // The last text node starting at or before i (for an end: strictly before i).
    const at = (i, isEnd) => {
      let lo = 0;
      let hi = m.parts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (isEnd ? m.bases[mid] < i : m.bases[mid] <= i) lo = mid;
        else hi = mid - 1;
      }
      return [m.parts[lo], Math.max(0, Math.min(i - m.bases[lo], m.parts[lo].length))];
    };
    const r = document.createRange();
    r.setStart(...at(start, false));
    r.setEnd(...at(end, true));
    return r;
  }

  const sameEnd = (a, b) => { let n = 0; while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n += 1; return n; };
  const sameStart = (a, b) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n += 1; return n; };

  // Where `needle` occurs in `hay` with the closest matching context; ties go to the one nearest `hint`.
  function bestMatch(hay, needle, prefix, suffix, hint) {
    let best = -1;
    let bestScore = -1;
    let i = hay.indexOf(needle);
    for (let tries = 0; i >= 0 && tries < 1000; tries += 1) {
      const score = sameEnd(hay.slice(Math.max(0, i - prefix.length), i), prefix)
        + sameStart(hay.slice(i + needle.length, i + needle.length + suffix.length), suffix);
      if (score > bestScore || (score === bestScore && Math.abs(i - hint) < Math.abs(best - hint))) {
        best = i;
        bestScore = score;
      }
      i = hay.indexOf(needle, i + 1);
    }
    return best;
  }

  const squash = (s) => s.replace(/\s+/g, " ");

  function locate(rec) {
    const m = pageText();
    const exact = typeof rec.exact === "string" ? rec.exact : "";
    if (!exact) return null;
    const prefix = String(rec.prefix || "");
    const suffix = String(rec.suffix || "");
    const hint = Number.isFinite(rec.start) ? rec.start : 0;
    if (m.text.startsWith(exact, hint)) return [hint, hint + exact.length];
    const i = bestMatch(m.text, exact, prefix, suffix, hint);
    if (i >= 0) return [i, i + exact.length];

    // Same again with every run of whitespace counted as one space (the page was re-wrapped or re-indented).
    if (!m.collapsed) {
      const map = [];
      let s = "";
      for (let j = 0; j < m.text.length; j += 1) {
        const ws = /\s/.test(m.text[j]);
        if (ws && s.endsWith(" ")) continue;
        s += ws ? " " : m.text[j];
        map.push(j);
      }
      m.collapsed = { s, map };
    }
    const { s, map } = m.collapsed;
    const needle = squash(exact);
    const k = bestMatch(s, needle, squash(prefix), squash(suffix), -1);
    if (k < 0) return null;
    return [map[k], map[k + needle.length - 1] + 1];
  }

  // `refresh` (on page load only): bring each record's title and address up to date, and flag the ones
  // that can't be found, so the highlights page can show them. Not done for changes from other tabs,
  // which already did the same.
  function placeMarks(list, { refresh = false } = {}) {
    marks = [];
    orphans = [];
    for (const rec of list) {
      if (!rec || typeof rec !== "object") continue;
      const span = locate(rec);
      const range = span && rangeFor(...span);
      if (range) marks.push({ start: span[0], end: span[1], range, rec });
      else orphans.push(rec);
    }
    marks.sort((a, b) => a.start - b.start);
    paintMarks();
    if (marks.length || orphans.length) rememberMarked();
    if (!refresh) return;
    let changed = false;
    const set = (rec, k, v) => {
      if (v === undefined ? k in rec : rec[k] === v) return;
      if (v === undefined) delete rec[k];
      else rec[k] = v;
      changed = true;
    };
    for (const m of marks) set(m.rec, "missing", undefined);
    for (const rec of orphans) set(rec, "missing", true);
    for (const rec of [...marks.map((m) => m.rec), ...orphans]) {
      set(rec, "title", pageTitle());
      set(rec, "url", pageUrl());
    }
    if (changed) storeMarks();
  }

  function pageTitle() {
    if (clean(document.title || "")) return clean(document.title);
    // Some MIA pages have an empty <title>: use the first heading with letters in it instead.
    const h = [...document.body.querySelectorAll("h1, h2, h3")].find((x) => hasLetters(clean(x.textContent)));
    if (h) return clean(h.textContent).slice(0, 160);
    try { return decodeURIComponent(location.pathname); } catch { return location.pathname; }
  }

  function pageUrl() {
    return location.origin + location.pathname;
  }

  function paintMarks() {
    const counts = [];
    for (const { id } of COLORS) {
      const ranges = marks.filter((m) => colorOf(m.rec) === id).map((m) => m.range);
      if (ranges.length) CSS.highlights.set(`${MARK}-${id}`, new Highlight(...ranges));
      else CSS.highlights.delete(`${MARK}-${id}`);
      if (ranges.length) counts.push(`${id}:${ranges.length}`);
    }
    const noted = marks.filter((m) => m.rec.note).map((m) => m.range);
    if (noted.length) CSS.highlights.set(NOTED, new Highlight(...noted));
    else CSS.highlights.delete(NOTED);
    // These let the test suite see what was placed, in which colours, and how many have notes.
    root.dataset.miarMarks = String(marks.length);
    root.dataset.miarMarkColors = counts.join(",");
    root.dataset.miarNotes = String(noted.length);
    root.dataset.miarTagged = String(marks.filter((m) => tagsOf(m.rec).length).length);
    hideNotePop(); // what it showed may have changed
  }

  function makeMark(start, end, color) {
    const { text } = pageText();
    const rec = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      exact: text.slice(start, end),
      prefix: text.slice(Math.max(0, start - MARK_CONTEXT), start),
      suffix: text.slice(end, end + MARK_CONTEXT),
      start,
      created: Date.now(),
      color,
      title: pageTitle(),
      url: pageUrl(),
    };
    return { start, end, range: rangeFor(start, end), rec };
  }

  // A new highlight swallows any it overlaps, so there is never more than one layer of colour.
  // It takes the colour it was made with, and keeps the notes of the ones it swallowed, in reading order.
  function addMark(start, end, color) {
    const hit = marks.filter((m) => m.start < end && start < m.end);
    for (const m of hit) {
      start = Math.min(start, m.start);
      end = Math.max(end, m.end);
    }
    marks = marks.filter((m) => !hit.includes(m));
    const mark = makeMark(start, end, color);
    const notes = hit.map((m) => m.rec.note).filter(Boolean);
    if (notes.length) mark.rec.note = notes.join("\n\n").slice(0, NOTE_MAX);
    const tags = parseTags(hit.flatMap((m) => tagsOf(m.rec)).join(","));
    if (tags.length) mark.rec.tags = tags;
    marks.push(mark);
    marks.sort((a, b) => a.start - b.start);
    paintMarks();
    storeMarks();
    rememberMarked();
    return mark;
  }

  function rememberMarked() {
    if (settings.markedBefore) return;
    settings.markedBefore = true;
    save();
  }

  function recolorMark(mark, color) {
    if (colorOf(mark.rec) === color) return;
    mark.rec.color = color;
    paintMarks();
    storeMarks();
  }

  // Save a highlight's note and tags (tags left out: unchanged). Stores only if something changed.
  function setNote(mark, text, tags = null) {
    const note = String(text).trim().slice(0, NOTE_MAX);
    const noteChanged = (mark.rec.note || "") !== note;
    const tagsChanged = tags !== null && tags.join("\n") !== tagsOf(mark.rec).join("\n");
    if (!noteChanged && !tagsChanged) return;
    if (noteChanged) { if (note) mark.rec.note = note; else delete mark.rec.note; }
    if (tagsChanged) { if (tags.length) mark.rec.tags = tags; else delete mark.rec.tags; }
    paintMarks();
    storeMarks();
  }

  function removeMark(mark) {
    marks = marks.filter((m) => m !== mark);
    paintMarks();
    storeMarks();
  }

  // The current selection as a span of page text, trimmed of whitespace, or null if there is nothing to highlight.
  function selectionState() {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const anc = range.commonAncestorContainer;
    if (anc.getRootNode() !== document || !document.body.contains(anc)) return null;
    const el = anc.nodeType === Node.ELEMENT_NODE ? anc : anc.parentElement;
    if (!el || el.closest("#miar-host, #miar-standby, input, textarea, select, [contenteditable]")) return null;

    const { text } = pageText();
    let start = textOffset(range.startContainer, range.startOffset);
    let end = textOffset(range.endContainer, range.endOffset);
    while (start < end && /\s/.test(text[start])) start += 1;
    while (end > start && /\s/.test(text[end - 1])) end -= 1;
    if (end <= start) return null;

    const backward = range.startContainer === sel.focusNode && range.startOffset === sel.focusOffset;
    const remove = marks.find((m) => m.start <= start && end <= m.end) || null;
    return { source: "selection", start, end, remove, range, backward };
  }

  function onSelectionChange() {
    if (pointerDown) return; // wait until the drag ends
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      const state = settings.enabled ? selectionState() : null;
      if (state) {
        const rects = [...state.range.getClientRects()].filter((r) => r.width || r.height);
        // Selected with the pointer: open above the line the pointer is on, centred on the pointer.
        // Selected with the keyboard: above the end the selection was extended to.
        const p = lastPointer && Date.now() - lastPointer.time < 1500 ? lastPointer : null;
        if (p && rects.length) {
          const dist = (r) => (p.y < r.top ? r.top - p.y : p.y > r.bottom ? p.y - r.bottom : 0);
          const line = rects.reduce((a, b) => (dist(b) < dist(a) ? b : a));
          showMarkMenu(state, line, p.x);
        } else {
          const rect = state.backward ? rects[0] : rects[rects.length - 1];
          if (rect) showMarkMenu(state, rect);
        }
      } else if (markState?.source === "selection") {
        hideMarkMenu();
      }
    }, 120);
  }

  // The highlight under a point in the window, and the line box of it there, or null.
  // `only` narrows the search, for example to highlights with a note.
  function markAt(x, y, only = marks) {
    if (!only.length) return null;
    const c = caretAt(x, y);
    if (!c?.node || c.node.getRootNode() !== document) return null;
    const inside = (r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1;
    for (const m of only) {
      let hit = false;
      try { hit = m.range.isPointInRange(c.node, c.offset); } catch { /* node outside the document */ }
      const rect = hit && [...m.range.getClientRects()].find(inside);
      if (rect) return { mark: m, rect };
    }
    return null;
  }

  // A plain click on highlighted text opens the menu for it: colours, the note, Remove.
  function markClick(e) {
    hideMarkMenu();
    if (!marks.length || e.target.closest?.("a[href]")) return;
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed) return; // the end of a drag, handled by the selection button
    const hit = markAt(e.clientX, e.clientY);
    if (hit) showMarkMenu({ source: "click", start: hit.mark.start, end: hit.mark.end, remove: hit.mark }, hit.rect, e.clientX);
  }

  // While the pointer rests on a highlight with a note, the note shows in a small card under the line,
  // like a footnote. It stays while the pointer is on the card, so a long note can be scrolled.
  let hoverMark = null;
  let hoverTimer = 0;
  let hoverFrame = 0;
  let hoverOnPop = false; // the pointer went onto the card, so leaving it must hide it again

  function onMarkHover(e) {
    if (hoverFrame || !ui) return;
    const { clientX: x, clientY: y, buttons } = e;
    const path = e.composedPath();
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      if (path.includes(ui.notePop)) { clearTimeout(hoverTimer); hoverOnPop = true; return; }
      const noted = marks.filter((m) => m.rec.note || tagsOf(m.rec).length);
      const hit = buttons || !settings.enabled || path.includes(ui.host) ? null : markAt(x, y, noted);
      const mark = hit?.mark || null;
      if (mark === hoverMark && !hoverOnPop) return;
      hoverOnPop = false;
      hoverMark = mark;
      clearTimeout(hoverTimer);
      hoverTimer = mark ? setTimeout(() => showNotePop(mark, hit.rect, x), 250) : setTimeout(hideNotePop, 200);
    });
  }

  function showNotePop(mark, rect, x) {
    // Not while the menu is open on the same highlight, where the note can be edited.
    const tags = tagsOf(mark.rec);
    if (!ui || (!mark.rec.note && !tags.length) || !marks.includes(mark) || markState?.remove === mark) return;
    const pop = ui.notePop;
    ui.notePopBody.hidden = !mark.rec.note;
    ui.notePopBody.textContent = mark.rec.note || "";
    // Under the note: the colour's name, when the colour has been given one (like "Definition"), and the tags.
    const color = colorOf(mark.rec);
    const foot = [];
    if (colorNames[color]) {
      const c = document.createElement("span");
      c.className = "pop-color";
      c.textContent = colorNames[color];
      c.style.setProperty("--line", `var(--miar-mark-${color}-line)`);
      foot.push(c);
    }
    for (const t of tags) {
      const chip = document.createElement("span");
      chip.className = "pop-tag";
      chip.textContent = t;
      foot.push(chip);
    }
    ui.notePopTag.replaceChildren(...foot);
    ui.notePopTag.hidden = !foot.length;
    ui.notePopTag.classList.toggle("alone", !mark.rec.note);
    showEl(pop);
    pop.scrollTop = 0;
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const left = Math.min(Math.max(8, x - w / 2), root.clientWidth - w - 8);
    const below = rect.bottom + 8 + h < window.innerHeight;
    pop.style.left = left + window.scrollX + "px";
    pop.style.top = Math.max(8, below ? rect.bottom + 8 : rect.top - h - 8) + window.scrollY + "px";
  }

  function hideNotePop() {
    clearTimeout(hoverTimer);
    hoverMark = null;
    if (ui) hideEl(ui.notePop);
  }

  // Show and hide for the floating menu and the note card: hiding plays a short fall first, like the
  // toolbar's panels, unless reduced motion is asked for. Showing again cancels a hide still under way.
  const hideTimers = new WeakMap();
  function showEl(el) {
    clearTimeout(hideTimers.get(el));
    el.classList.remove("leaving");
    el.hidden = false;
  }
  function hideEl(el) {
    if (el.hidden || el.classList.contains("leaving")) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { el.hidden = true; return; }
    el.classList.add("leaving");
    hideTimers.set(el, setTimeout(() => { el.hidden = true; el.classList.remove("leaving"); }, 120));
  }

  // With a colour (a swatch): highlight in it, or recolour the highlight the state is on.
  // Without (Alt+M, the toolbar button, Remove): highlight in the last colour used, or remove.
  // Picking a colour leaves the menu open, now belonging to that highlight, so colours can be tried one after
  // another (and a note added). Remove, Alt+M and the toolbar button close it.
  function actOnMark(state, color = null) {
    if (color) {
      flushNote();
      const mark = state.remove || addMark(state.start, state.end, color);
      if (state.remove) recolorMark(mark, color);
      pickColor(color);
      if (state.source === "selection") document.getSelection()?.removeAllRanges();
      if (!ui || ui.mark.hidden) return;
      markState = { source: "click", start: mark.start, end: mark.end, remove: mark };
      labelSwatches();
      ui.markBtn.hidden = false;
      ui.markBtn.title = `Remove the highlight${mark.rec.note ? " and its note" : ""} (${MARK_SHORTCUT})`;
      placeMarkMenu();
      return;
    }
    hideMarkMenu();
    if (state.remove) removeMark(state.remove);
    else addMark(state.start, state.end, settings.markColor);
    if (state.source === "selection") document.getSelection()?.removeAllRanges();
  }

  function pickColor(color) {
    if (settings.markColor === color) return;
    settings.markColor = color;
    showToolColor();
    save();
  }

  // The line under the toolbar's highlighter icon shows the colour Alt+M will use.
  function showToolColor() {
    ui?.host.style.setProperty("--miar-cur-line", `var(--miar-mark-${settings.markColor}-line)`);
  }

  // Swatch names, shown in a label above each dot (data-name, see .sw::after). On a highlight the swatches
  // change its colour; over a selection, they make one.
  function labelSwatches() {
    if (!ui) return;
    const current = markState?.remove ? colorOf(markState.remove.rec) : settings.markColor;
    for (const b of ui.swatches) {
      const id = b.dataset.color;
      const name = colorName(id);
      const isCurrent = id === current;
      b.classList.toggle("current", isCurrent);
      if (markState?.remove) {
        b.setAttribute("aria-pressed", String(isCurrent));
        b.setAttribute("aria-label", isCurrent ? name : `Change to ${name}`);
      } else {
        b.removeAttribute("aria-pressed");
        b.setAttribute("aria-label", `Highlight in ${name}`);
      }
      b.dataset.name = name;
    }
  }

  // Above `rect` (a line of text), centred on x if given, otherwise on the rect; below it if there's no room above.
  // On a highlight with a note, the note shows straight away.
  function showMarkMenu(state, rect, x = rect.left + rect.width / 2) {
    if (!ui) return;
    flushNote();
    markState = state;
    markAnchor = { top: rect.top + window.scrollY, bottom: rect.bottom + window.scrollY, x: x + window.scrollX };
    labelSwatches();
    hideNotePop();
    ui.markBtn.hidden = !state.remove;
    ui.markBtn.title = `Remove the highlight${state.remove?.rec.note ? " and its note" : ""} (${MARK_SHORTCUT})`;
    const note = state.remove?.rec.note || "";
    ui.markNoteBtn.title = state.remove ? (note || tagsOf(state.remove.rec).length ? "Edit the note and tags" : "Add a note or tags") : "Highlight and add a note or tags";
    showNoteEditor(false);
    showEl(ui.mark);
    placeMarkMenu();
  }

  function placeMarkMenu() {
    if (!markAnchor) return;
    const { top, bottom, x } = markAnchor;
    const w = ui.mark.offsetWidth;
    const h = ui.mark.offsetHeight;
    const left = Math.min(Math.max(window.scrollX + 8, x - w / 2), window.scrollX + root.clientWidth - w - 8);
    const above = top - h - 6 >= window.scrollY + 8;
    ui.mark.style.left = left + "px";
    ui.mark.style.top = (above ? top - h - 6 : bottom + 6) + "px";
  }

  function showNoteEditor(open, text = "") {
    ui.markNote.hidden = !open;
    ui.mark.classList.toggle("noting", open);
    ui.markNoteBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      ui.markText.value = text;
      fitNote();
    }
  }

  // The note box grows with its text, up to half the window. It has to be visible to be measured.
  function fitNote() {
    ui.markText.style.height = "auto";
    ui.markText.style.height = Math.min(ui.markText.scrollHeight + 2, Math.max(120, window.innerHeight * 0.5)) + "px";
  }

  // The Note button. Over a selection it highlights first, in the last colour used. The menu then belongs to
  // that highlight rather than to the selection, so the selection going away doesn't close it.
  function openNote() {
    if (!markState) return;
    let mark = markState.remove;
    if (!mark) {
      mark = addMark(markState.start, markState.end, settings.markColor);
      document.getSelection()?.removeAllRanges();
    } else if (!ui.markNote.hidden) {
      ui.markText.focus();
      return;
    }
    if (markState.source === "selection") document.getSelection()?.removeAllRanges();
    markState = { source: "click", start: mark.start, end: mark.end, remove: mark };
    labelSwatches();
    ui.markBtn.hidden = false;
    ui.markBtn.title = "Remove the highlight and its note";
    showNoteEditor(true, mark.rec.note || "");
    ui.markTags.value = tagsOf(mark.rec).join(", ");
    loadAllTags().then(() => { renderTagSuggest(); placeMarkMenu(); });
    fitNote(); // again, now that the box is showing
    placeMarkMenu();
    ui.markText.focus();
    ui.markText.setSelectionRange(ui.markText.value.length, ui.markText.value.length);
  }

  function onNoteInput() {
    fitNote();
    placeMarkMenu();
    clearTimeout(noteTimer);
    noteTimer = setTimeout(flushNote, 400);
  }

  // Save what's in the note box and the tags field now, if they belong to a highlight.
  function flushNote() {
    clearTimeout(noteTimer);
    if (!ui || ui.markNote.hidden || !markState?.remove) return;
    if (marks.includes(markState.remove)) setNote(markState.remove, ui.markText.value, parseTags(ui.markTags.value));
  }

  // Tags used on any page, most used first, for the "used before" suggestions under the tags field.
  let allTags = [];
  function loadAllTags() {
    return Promise.resolve()
      .then(() => api?.storage?.local.get(null))
      .then((all) => {
        const count = new Map();
        for (const [k, list] of Object.entries(all || {})) {
          if (!k.startsWith("marks:") || !Array.isArray(list)) continue;
          for (const r of list) for (const t of tagsOf(r)) count.set(t, (count.get(t) || 0) + 1);
        }
        allTags = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
      })
      .catch(() => {});
  }

  // Up to six tags used before that match what is being typed after the last comma (all of them while
  // nothing is typed yet), leaving out ones already in the field. Clicking one completes it.
  function renderTagSuggest() {
    const value = ui.markTags.value;
    const typed = value.slice(value.lastIndexOf(",") + 1).trim().toLowerCase();
    const have = new Set(parseTags(value.slice(0, value.lastIndexOf(",") + 1)).map((t) => t.toLowerCase()));
    if (typed && allTags.some((t) => t.toLowerCase() === typed)) have.add(typed);
    const options = allTags.filter((t) => !have.has(t.toLowerCase()) && (!typed || t.toLowerCase().includes(typed))).slice(0, 6);
    ui.markSuggest.replaceChildren(...options.map((t) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tag-suggest";
      b.textContent = t;
      b.addEventListener("click", () => {
        const head = value.slice(0, value.lastIndexOf(",") + 1);
        ui.markTags.value = `${head}${head ? " " : ""}${t}, `;
        ui.markTags.focus();
        onTagsInput();
      });
      return b;
    }));
    ui.markSuggest.hidden = !options.length;
  }

  function onTagsInput() {
    renderTagSuggest();
    placeMarkMenu();
    clearTimeout(noteTimer);
    noteTimer = setTimeout(flushNote, 400);
  }

  // The toolbar's highlights panel. Until you have highlighted something it explains how; after that it
  // shows this page's count and the way to all highlights, with the explanation behind the info button.
  // Highlights made before markedBefore existed (0.11) are looked for in storage once.
  function openHint() {
    const show = () => {
      const known = settings.markedBefore;
      ui.hintHow.hidden = known;
      ui.hintInfo.hidden = !known;
      ui.hintInfo.setAttribute("aria-expanded", "false");
      ui.hintNav.hidden = !known;
      const n = marks.length;
      ui.hintArrows.hidden = !n;
      ui.hintCount.textContent = n ? `${n} ${n === 1 ? "highlight" : "highlights"} on this page` : "None on this page yet";
      ui.hintAll.textContent = known ? "Open all highlights" : "See all highlights, export or back up";
      ui.hint.classList.add("open");
      ui.markToolBtn?.setAttribute("aria-expanded", "true");
    };
    if (settings.markedBefore) { show(); return; }
    Promise.resolve()
      .then(() => api?.storage?.local.get(null))
      .then((all) => { if (Object.keys(all || {}).some((k) => k.startsWith("marks:"))) rememberMarked(); })
      .catch(() => {})
      .then(show);
  }

  // The panel's arrows: the next highlight below the reading line (a third of the way down the window),
  // or the previous one above it, going round at the ends. It glides there and flashes.
  function jumpToMark(dir) {
    if (!marks.length) return;
    const line = window.innerHeight * 0.3;
    const tops = marks.map((m) => m.range.getBoundingClientRect().top);
    let i = dir > 0 ? tops.findIndex((t) => t > line + 4) : tops.findLastIndex((t) => t < line - 4);
    if (i < 0) i = dir > 0 ? 0 : marks.length - 1;
    const m = marks[i];
    hideMarkMenu();
    glideTo(m.range, { at: 0.3, done: () => flash(m.range) });
    ui.hintCount.textContent = `Highlight ${i + 1} of ${marks.length}`;
  }

  function hideMarkMenu() {
    flushNote();
    if (ui) {
      if (ui.mark.contains(ui.shadow.activeElement)) ui.shadow.activeElement.blur();
      hideEl(ui.mark);
    }
    markState = null;
    markAnchor = null;
  }

  /* ---------- Resume where you left off ---------- */

  // About a second after you stop scrolling, the word a third of the way down the window is saved for
  // this page, as text with context like a highlight, so a new text size, width or a small edit to the
  // page doesn't lose it. On the next visit a card offers to go back there.
  const PLACE_CHARS = 40;
  let placeTimer = 0;
  let resumeAt = null; // { range, sentence } while the card is showing

  function startPlace() {
    window.addEventListener("scroll", onPlaceScroll, { passive: true });
    window.addEventListener("pagehide", () => { clearTimeout(placeTimer); savePlace(); });
    // A link to a section of the page means you came for that place, not your old one.
    if (location.hash.length > 1) return;
    const key = pageKey("place");
    Promise.resolve()
      .then(() => api?.storage?.local.get(key))
      .then((stored) => offerResume(stored?.[key]))
      .catch(() => {});
  }

  function onPlaceScroll() {
    clearTimeout(placeTimer);
    if (resumeAt) {
      // Already there (scrolled by hand, or the browser restored the position): the card has done its job.
      const r = resumeAt.range.getBoundingClientRect();
      if (r.bottom > 0 && r.top < window.innerHeight) hideResume();
      return; // don't overwrite the saved place while it is still on offer
    }
    placeTimer = setTimeout(savePlace, 1000);
  }

  function savePlace() {
    if (resumeAt || !ui) return;
    const key = pageKey("place");
    const store = (fn) => Promise.resolve().then(fn).catch(() => {});
    // Back at the start: nothing to come back to.
    if (window.scrollY < window.innerHeight / 2) {
      store(() => api?.storage?.local.remove(key));
      return;
    }
    const anchor = captureAnchor();
    if (!anchor) return;
    const { text } = pageText();
    let start = textOffset(anchor.mark.startContainer, anchor.mark.startOffset);
    // From the start of the word. Chinese, Japanese and Korean have no spaces between words, so there
    // every character counts as one; the cap covers very long words and runs without spaces.
    const cjk = (c) => new RegExp(CJK.source).test(c);
    for (let n = 0; n < 30 && start > 0 && /\S/.test(text[start - 1]) && !cjk(text[start - 1]) && !cjk(text[start]); n += 1) start -= 1;
    const exact = text.slice(start, start + PLACE_CHARS);
    if (!exact.trim()) return;
    const rec = {
      exact,
      prefix: text.slice(Math.max(0, start - MARK_CONTEXT), start),
      suffix: text.slice(start + exact.length, start + exact.length + MARK_CONTEXT),
      start,
      // How far down the window the word was. Usually a third, but further when that point fell on
      // a blank line, so resume lands it where it was rather than always at a third.
      at: Math.round(Math.min(0.9, Math.max(0.05, anchor.top / window.innerHeight)) * 1000) / 1000,
      saved: Date.now(),
    };
    store(() => api?.storage?.local.set({ [key]: rec }));
  }

  function offerResume(rec) {
    if (!rec || typeof rec !== "object" || !settings.enabled || !ui) return;
    const span = locate(rec);
    const range = span && rangeFor(span[0], span[0] + 1);
    if (!range) return;
    // Not worth a card if the place is already on screen.
    const r = range.getBoundingClientRect();
    if (r.bottom > 0 && r.top < window.innerHeight) return;
    const sentence = sentenceRange(range.startContainer, range.startOffset);
    let snippet = clean(sentence?.toString() || rec.exact);
    if (snippet.length > 120) snippet = snippet.slice(0, 118).trimEnd() + "…";
    const at = typeof rec.at === "number" && rec.at > 0 && rec.at < 1 ? rec.at : 0.33; // older records have none
    resumeAt = { range, sentence, at };
    ui.resumeText.textContent = snippet;
    ui.resume.hidden = false;
  }

  function resume() {
    if (!resumeAt) return;
    const { range, sentence, at } = resumeAt;
    hideResume();
    // Land the word where it was saved from, then flash its sentence.
    glideTo(range, { at, done: () => { if (sentence) flash(sentence); } });
  }

  function hideResume() {
    resumeAt = null;
    if (ui) ui.resume.hidden = true;
  }

  /* ---------- Scrolling to a section or note ---------- */

  // Section ids the reader adds to headings (miar-h3) don't exist when the browser handles the address,
  // so a link such as page.htm#miar-h3 would open at the top. Go there once they exist. A reload or
  // Back restores the earlier scroll position afterwards, which takes precedence.
  function jumpToOwnAnchor() {
    let id = location.hash.slice(1);
    try { id = decodeURIComponent(id); } catch { /* keep as is */ }
    if (!/^miar-h\d+$/.test(id)) return;
    const el = document.getElementById(id);
    if (el) window.scrollBy({ top: el.getBoundingClientRect().top - 24, left: 0, behavior: "instant" });
  }

  // A short eased scroll with a fixed time limit. The browser's own smooth scrolling varies in speed
  // between browsers and can drag on across a long chapter. Any wheel, touch, key or click stops it.
  let glideFrame = 0;
  let glideStop = null;
  // `target` is an element or a Range. `at` lands it that far down the window (0 to 1) instead.
  function glideTo(target, { center = false, at = null, done = null } = {}) {
    glideStop?.();
    const rect = target.getBoundingClientRect();
    const startY = window.scrollY;
    const max = root.scrollHeight - window.innerHeight;
    const offset = center ? rect.top + rect.height / 2 - window.innerHeight / 2
      : at !== null ? rect.top - window.innerHeight * at
      : rect.top - 24; // a little room above a heading
    const endY = Math.max(0, Math.min(max, startY + offset));
    const dist = endY - startY;
    const jump = (y) => window.scrollTo({ top: y, left: window.scrollX, behavior: "instant" });
    if (Math.abs(dist) < 2) {
      done?.();
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      jump(endY);
      done?.();
      return;
    }

    const duration = Math.min(650, 300 + Math.abs(dist) / 40); // ms: short hops quick, long ones capped
    const t0 = performance.now();
    const events = ["wheel", "touchstart", "keydown", "pointerdown"];
    const stop = () => {
      cancelAnimationFrame(glideFrame);
      events.forEach((t) => window.removeEventListener(t, stop, true));
      glideStop = null;
    };
    events.forEach((t) => window.addEventListener(t, stop, { capture: true, passive: true }));
    glideStop = stop;
    const step = (now) => {
      const p = Math.min(1, (now - t0) / duration);
      jump(startY + dist * (1 - Math.pow(1 - p, 3))); // ease out: fast start, gentle landing
      if (p < 1) {
        glideFrame = requestAnimationFrame(step);
      } else {
        stop();
        done?.();
      }
    };
    glideFrame = requestAnimationFrame(step);
  }

  /* ---------- Footnotes ---------- */

  function samePageTarget(a) {
    if (!a.hash || a.hash.length < 2) return null;
    if (a.origin !== location.origin || a.pathname !== location.pathname) return null;
    let id;
    try { id = decodeURIComponent(a.hash.slice(1)); } catch { return null; }
    return document.getElementById(id) || document.getElementsByName(id)[0] || null;
  }

  function noteFor(a) {
    if (!REF_TEXT.test(a.textContent)) return null;
    const target = samePageTarget(a);
    if (!target) return null;
    // Notes sit after their marker. This also skips the note's own back-link.
    if (!(a.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;

    let block = target.closest("p, li, dd, td");
    // An empty <a name="..."> placed just before the note paragraph.
    if (!block && !target.textContent.trim()) block = target.nextElementSibling;
    if (!block) block = target.closest("div");
    if (!block || block === document.body) return null;
    // The note shares a container with the text (e.g. one table cell split by <br>): take the line
    // that follows the note's anchor instead of the whole container.
    if (block.contains(a)) return lineAfter(target);
    if (block.textContent.length > 4000) return null; // matched a whole section, not a note
    return block;
  }

  // The text after an anchor up to the next line break, block or other anchor, as a Range.
  function lineAfter(target) {
    const stop = (n) => n.nodeName === "BR" || (n.nodeType === 1 && (/^(P|DIV|TABLE|UL|OL|HR|H[1-6])$/.test(n.nodeName) || (n.nodeName === "A" && (n.name || n.id))));
    let end = null;
    let text = "";
    for (let n = target.nextSibling; n && !stop(n); n = n.nextSibling) {
      text += n.textContent;
      end = n;
    }
    if (!end || !text.trim() || text.length > 2000) return null;
    const range = document.createRange();
    range.setStartAfter(target);
    range.setEndAfter(end);
    return { range, anchor: target };
  }

  function markFootnotes() {
    document.querySelectorAll('a[href*="#"]').forEach((a) => {
      const note = noteFor(a);
      if (!note) return;
      notes.set(a, note);
      a.classList.add("miar-ref");
    });
  }

  function showPop(a) {
    const note = notes.get(a);
    if (!note || !ui) return;

    // A note is either an element, or a line of text inside a shared container (see lineAfter).
    const noteEl = note.range ? note.anchor.parentElement : note;
    const content = note.range ? note.range.cloneContents() : note.cloneNode(true);
    for (const el of [content, ...content.querySelectorAll("[id], [name]")]) {
      if (el.removeAttribute) {
        el.removeAttribute("id");
        el.removeAttribute("name");
      }
    }
    const label = content.querySelector("a");
    if (!note.range && label && REF_TEXT.test(label.textContent)) label.remove();
    ui.popBody.replaceChildren(...content.childNodes);
    ui.pop.dir = getComputedStyle(noteEl).direction; // Arabic notes read right-to-left

    const pop = ui.pop;
    pop.hidden = false;
    const r = a.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const vw = root.clientWidth;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), vw - w - 8);
    const below = r.bottom + 8 + h < window.innerHeight;
    const top = below ? r.bottom + 8 : r.top - h - 8;
    pop.style.left = left + window.scrollX + "px";
    pop.style.top = Math.max(8, top) + window.scrollY + "px";

    ui.popGoto.onclick = () => {
      hidePop();
      glideTo(note.anchor || note, { center: true });
    };
    activeRef = a;
  }

  function hidePop() {
    if (ui) ui.pop.hidden = true;
    activeRef = null;
  }

  function closeMenus() {
    if (!ui) return;
    ui.widthMenu.classList.remove("open");
    ui.widthBtn.setAttribute("aria-expanded", "false");
    ui.toc.classList.remove("open");
    ui.tocBtn?.setAttribute("aria-expanded", "false");
    ui.hint.classList.remove("open");
    ui.markToolBtn?.setAttribute("aria-expanded", "false");
  }

  function onClick(e) {
    if (!ui) return;
    const path = e.composedPath();
    if (path.includes(ui.pop) || path.includes(ui.bar) || path.includes(ui.toc) || path.includes(ui.mark) || path.includes(ui.hint)) return;
    closeMenus();
    if (!settings.enabled) return;

    const a = e.target.closest?.("a.miar-ref");
    const plain = e.button === 0 && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
    if (a && plain) {
      e.preventDefault();
      hideMarkMenu();
      if (activeRef === a && !ui.pop.hidden) hidePop();
      else showPop(a);
      return;
    }
    hidePop();
    if (CAN_MARK && plain) markClick(e);
  }

  /* ---------- Contents ---------- */

  // Headings that read like a section ("1.", "IV.", "B.", "Part", "Глава", "第三章", "[7.") versus
  // page-header material such as an author name, the work's title or a date line.
  const SECTION_LIKE = /^\s*(\[|\(?[ivxlcdm]+[.)]\s|\(?\d+[.)]|[a-zа-я][.)]\s|§|第.{1,6}[章节篇部卷]|(part|chapter|section|book|appendix|preface|introduction|afterword|notes?|endnotes|teil|kapitel|abschnitt|anhang|vorwort|einleitung|parte|cap[ií]tulo|secci[oó]n|libro|pr[oó]logo|ap[eé]ndice|глава|часть|раздел|книга|приложение|предисловие|введение|примечания)(?=[\s.:,;\d]|$))/i; // explicit boundary: \b only knows Latin letters
  // "(1967-1928)", "1917", "(Juli 1973)", "[March 1919]"
  const DIGITS = "\\d\u06F0-\u06F9\u0660-\u0669"; // ASCII, Persian and Arabic-Indic digits
  const YEAR = new RegExp(`[${DIGITS}]{3,4}`);
  const isDateLine = (t) => new RegExp(`^[\\s()[\\]${DIGITS}.,–—\\-\\/]+$`).test(t) || (/^[([].*[)\]]$/.test(t) && YEAR.test(t) && t.length <= 40);
  // "А. Коллонтай", or a name followed by a date in brackets: "لئون تروتسکی (اکتبر ۱۹۳۸)"
  const isByline = (t) =>
    (t.split(/\s+/).length <= 4 && /^[A-ZА-ЯЁ]\.\s?/.test(t)) ||
    (t.split(/\s+/).length <= 8 && new RegExp(`\\([^()]*[${DIGITS}]{4}[^()]*\\)\\s*$`).test(t));
  // "* * *", "⁂", "———": scene breaks marked up as headings
  const hasLetters = (t) => /\p{L}/u.test(t);
  const SPLIT_LABEL = /^\s*((part|chapter|section|book|teil|kapitel|abschnitt|parte|cap[ií]tulo|secci[oó]n|libro|глава|часть|раздел|книга)\s*[ivxlcdm\d]*|[ivxlcdm]+|\d+)\s*[.:]?\s*$/i;

  function isBodyParagraph(p) {
    const len = textWeight(p.textContent);
    if (len < ARTICLE.minParaChars) return false;
    let linkLen = 0;
    p.querySelectorAll("a").forEach((a) => { linkLen += textWeight(a.textContent); });
    return linkLen / len <= ARTICLE.maxLinkRatio;
  }

  function collectContents() {
    const firstText = [...document.body.querySelectorAll("p, dd, blockquote")].find(isBodyParagraph) || firstTextBlock();
    const tags = [...document.body.querySelectorAll("h1, h2, h3, h4, h5")].map((h) => ({ h, text: clean(h.textContent), levelTag: h.tagName }));
    let items = contentsItems(tags, firstText, false);
    // Older pages (many Russian ones) have no heading tags: their titles are centred bold paragraphs.
    if (items.length < 2) items = contentsItems(pseudoHeadings(), firstText, true);

    // 3. Normalise levels: indent by the levels actually used, never more than one step deeper
    //    than the previous entry, at most three levels.
    if (items.length >= 2) {
      const levels = [...new Set(items.map((it) => it.levelTag))].sort();
      let prev = -1;
      return items.map((it, i) => {
        if (!it.h.id) it.h.id = "miar-h" + i;
        const depth = Math.min(levels.indexOf(it.levelTag), prev + 1, 2);
        prev = depth;
        return { href: "#" + encodeURIComponent(it.h.id), depth, text: it.text };
      });
    }

    // 4. No usable headings: reuse the page's own in-page contents links (MIA's chapter/section lists).
    const seen = new Set();
    const links = [];
    document.querySelectorAll('a[href*="#"]').forEach((a) => {
      if (notes.has(a) || REF_TEXT.test(a.textContent)) return;
      const text = clean(a.textContent);
      if (text.length < 3 || !samePageTarget(a) || seen.has(a.hash)) return;
      seen.add(a.hash);
      links.push({ href: a.hash, depth: 0, text });
    });
    return links.length >= 2 ? links : [];
  }

  // Steps 1 and 2 of the contents: `hs` is a list of { h, text, levelTag }, in page order.
  // `guessed` is true for headings recognised by their look rather than by their tag.
  function contentsItems(hs, firstText, guessed) {
    // 1. The page header: headings before the first real paragraph usually hold the author,
    //    the work's title and dates. Keep only the ones that read like sections, plus the last
    //    one right before the text (normally the opening section's title), unless it's a date or a byline.
    //    Guessed headings above the text are nearly always the work's own title, so only section-like ones stay.
    hs = hs.filter((x) => x.text && hasLetters(x.text));
    if (firstText) {
      const header = hs.filter((x) => x.h.compareDocumentPosition(firstText) & Node.DOCUMENT_POSITION_FOLLOWING);
      const last = header[header.length - 1];
      const drop = new Set(header.filter((x) => {
        if (isDateLine(x.text) || isByline(x.text)) return true;
        if (SECTION_LIKE.test(x.text)) return false;
        return guessed || x !== last;
      }));
      hs = hs.filter((x) => !drop.has(x) && !isDateLine(x.text));
    }

    // 2. Split headings: "SECTION 1" directly followed by "THE TWO FACTORS…" become one entry.
    const items = [];
    for (let i = 0; i < hs.length; i += 1) {
      const cur = hs[i];
      const next = hs[i + 1];
      let { text, levelTag } = cur;
      if (next && SPLIT_LABEL.test(text) && nextElementIs(cur.end || cur.h, next.h)) {
        text = `${text.replace(/[.:]\s*$/, "")}: ${next.text}`;
        levelTag = next.levelTag;
        i += 1;
      }
      items.push({ h: cur.h, text, levelTag });
    }
    return items;
  }

  // Titles on pages without heading tags: short centred paragraphs that are bold or in capitals,
  // such as <b><p align="center">ДОГМАТИЗМ И "СВОБОДА КРИТИКИ"</p></b>. Lettered subsections
  // ("а) ЧТО ЗНАЧИТ…") go one level below the rest.
  function pseudoHeadings() {
    const found = [];
    for (const el of document.body.querySelectorAll("p, div, center")) {
      const text = clean(el.textContent);
      if (text.length < 2 || text.length > 200 || !hasLetters(text)) continue;
      if (el.querySelector("p, div, center, table, ul, ol") || el.closest("h1, h2, h3, h4, h5, h6, #miar-host, #miar-standby")) continue;
      if (!/center/.test(getComputedStyle(el).textAlign)) continue;
      let linkLen = 0;
      el.querySelectorAll("a[href]").forEach((a) => { linkLen += clean(a.textContent).length; });
      if (linkLen > text.length / 2) continue; // centred navigation links
      const capitals = text === text.toUpperCase() && text !== text.toLowerCase();
      if (!capitals && !isBold(el)) continue;
      found.push({ h: el, text, levelTag: /^\s*[a-zа-яё][.)]\s/i.test(text) ? "P2" : "P1" });
    }
    // A title broken over two centred lines ("II. СТИХИЙНОСТЬ МАСС И СОЗНАТЕЛЬНОСТЬ" + "СОЦИАЛ-ДЕМОКРАТИИ") is one entry.
    const merged = [];
    for (const x of found) {
      const prev = merged[merged.length - 1];
      if (prev && nextElementIs(prev.end, x.h) && !SECTION_LIKE.test(x.text)) {
        prev.text += " " + x.text;
        prev.end = x.h;
      } else {
        merged.push({ ...x, end: x.h });
      }
    }
    return merged;
  }

  function isBold(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let any = false;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.data.trim()) continue;
      if (parseInt(getComputedStyle(n.parentElement).fontWeight, 10) < 600) return false;
      any = true;
    }
    return any;
  }

  // For pages without <p>: the first stretch of real text that isn't inside a heading or a link.
  function firstTextBlock() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement?.closest("h1, h2, h3, h4, h5, h6, a, script, style, #miar-host") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (textWeight(n.data) >= ARTICLE.minParaChars) return n;
    }
    return null;
  }

  // Old pages sometimes set whole passages in bold, or wrap the text in a bordered layout table.
  // Mark those so the stylesheet can show them as plain body text.
  function tidyLegacyMarkup() {
    for (const b of document.body.querySelectorAll("b, strong")) {
      if (textWeight(b.textContent) > 400) b.classList.add("miar-unbold");
    }
    for (const t of document.body.querySelectorAll("table")) {
      if (textWeight(t.textContent) > 800 && !t.closest(".miar-layout")) t.classList.add("miar-layout");
    }
    // Pictures and graphs on a line of their own (no text beside them in their paragraph) get centred.
    // Small ones, such as icons and decorations, stay where they are.
    for (const img of document.body.querySelectorAll("img, svg")) {
      const box = img.parentElement?.closest("p, div, center, td, th, li, blockquote");
      if (!box || box.classList.contains("miar-figure") || box.closest(".miar-layout") === box) continue;
      const w = parseInt(img.getAttribute("width"), 10);
      if (w && w < 80) continue;
      if (!box.textContent.trim() && !box.querySelector("table, p, div")) box.classList.add("miar-figure");
    }
    const total = textWeight(document.body.textContent);
    for (const q of document.body.querySelectorAll("blockquote, .quoteb, .indentb, .quote")) {
      if (textWeight(q.textContent) > total * 0.5) q.classList.add("miar-unquote");
    }
    markSpacers();
  }

  // Old pages add space with a <br> after a heading or rule, or an empty <p>&nbsp;</p>. The
  // stylesheet already spaces blocks, so these only widen the gaps. A <br> counts when nothing but
  // a block (or another such <br>) comes before it, so it never ends a line of text.
  // Empty blocks holding an id or a named anchor are kept, since links may point at them.
  function markSpacers() {
    const BLOCK = /^(H[1-6]|HR|P|DIV|CENTER|TABLE|BLOCKQUOTE|UL|OL|DL|PRE)$/;
    const prevNode = (n) => {
      let p = n.previousSibling;
      while (p && (p.nodeType === Node.COMMENT_NODE || (p.nodeType === Node.TEXT_NODE && !p.data.trim()))) p = p.previousSibling;
      return p;
    };
    for (const br of document.body.querySelectorAll("br")) {
      const p = prevNode(br);
      if (p?.nodeType === Node.ELEMENT_NODE && (BLOCK.test(p.tagName) || p.classList.contains("miar-gap"))) br.classList.add("miar-gap");
    }
    for (const el of document.body.querySelectorAll("p, div, center")) {
      if (el.textContent.trim() || el.id || el.querySelector("img, svg, video, iframe, object, table, hr, input, [id], a[name]")) continue;
      if (el.closest("#miar-host, #miar-standby")) continue;
      el.classList.add("miar-gap");
    }
  }

  // True when `b` is the next element after `a`, ignoring rules and empty anchors in between.
  function nextElementIs(a, b) {
    let el = a.nextElementSibling;
    while (el && (el.tagName === "HR" || (el.tagName === "A" && !el.textContent.trim()))) el = el.nextElementSibling;
    return el === b;
  }

  function clean(s) {
    return s.trim().replace(/\s+/g, " ");
  }

  /* ---------- Progress ---------- */

  let ticking = false;
  function onScroll() {
    if (ticking || !ui) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      const max = root.scrollHeight - window.innerHeight;
      ui.progress.style.transform = `scaleX(${max > 0 ? Math.min(1, window.scrollY / max) : 0})`;
    });
  }

  /* ---------- Standby pill on library and index pages ---------- */

  // Shows the reader is installed and waiting for a text. Clicking explains, and offers to use the
  // reader on this page anyway, for pages the detector gets wrong. Alt+R does the same.
  function buildStandby() {
    const host = document.createElement("div");
    host.id = "miar-standby";
    host.dataset.theme = effectiveTheme();
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>${STANDBY_CSS}</style>
      <div class="panel" hidden>
        <p>The reader turns on by itself when you open a text. This page looks like an index or a list of links.</p>
        <button type="button" class="use">Use reader on this page</button>
      </div>
      <button type="button" class="pill" aria-expanded="false" title="Reader is waiting for a text">
        <span class="dot" aria-hidden="true"></span><span>Reader</span><span class="hint">waiting for a text</span>
      </button>`;
    const pill = shadow.querySelector(".pill");
    const panel = shadow.querySelector(".panel");
    const toggle = (open) => {
      panel.hidden = !open;
      pill.setAttribute("aria-expanded", String(open));
    };
    pill.addEventListener("click", () => toggle(panel.hidden));
    shadow.querySelector(".use").addEventListener("click", forceReader);
    document.addEventListener("click", (e) => { if (!e.composedPath().includes(host)) toggle(false); });
    document.addEventListener("keydown", onStandbyKey);
    darkQuery.addEventListener("change", () => { if (!settings.theme) host.dataset.theme = effectiveTheme(); });
    document.body.append(host);
  }

  function onStandbyKey(e) {
    if (e.key === "Escape") document.getElementById("miar-standby")?.shadowRoot.querySelector(".panel")?.setAttribute("hidden", "");
    if (e.code === "KeyR" && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !isEditable(e.composedPath()[0])) {
      e.preventDefault();
      forceReader();
    }
  }

  // Turn the reader on for this page only; the automatic detection stays as it is for other pages.
  function forceReader() {
    document.removeEventListener("keydown", onStandbyKey);
    settings.enabled = true;
    startReader();
  }

  const STANDBY_CSS = `
    :host { all: initial; direction: ltr;
      --bg: #ffffff; --fg: #1c1c1a; --muted: #6a6a64; --rule: #e3e1da; --accent: #9b1c1c; }
    :host([data-theme="sepia"]) { --bg: #fbf6ec; --fg: #3b3127; --muted: #7d6e5c; --rule: #e2d6c1; --accent: #8a2b12; }
    :host([data-theme="dark"]) { --bg: #22211f; --fg: #e4e2dc; --muted: #9a978f; --rule: #34332f; --accent: #f08a7a; }
    [hidden] { display: none !important; }
    .pill, .panel {
      position: fixed; right: 16px; z-index: 2147483647; box-sizing: border-box;
      background: var(--bg); color: var(--fg); border: 1px solid var(--rule);
      box-shadow: 0 4px 18px rgb(0 0 0 / 0.12); font: 13px/1.4 system-ui, -apple-system, sans-serif;
    }
    .pill {
      all: unset; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; box-sizing: border-box;
      display: inline-flex; align-items: center; gap: 7px; height: 34px; padding: 0 13px 0 11px;
      background: var(--bg); color: var(--fg); border: 1px solid var(--rule); border-radius: 999px;
      box-shadow: 0 4px 18px rgb(0 0 0 / 0.12); font: 13px/1 system-ui, -apple-system, sans-serif; cursor: pointer;
    }
    .pill:hover, .pill:focus-visible { border-color: var(--muted); }
    .hint { color: var(--muted); }
    .dot {
      width: 7px; height: 7px; border-radius: 50%; box-sizing: border-box;
      border: 1.5px solid var(--muted); animation: waiting 2.4s ease-in-out infinite;
    }
    @keyframes waiting { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
    .panel {
      bottom: 60px; width: min(17rem, calc(100vw - 32px)); padding: 12px 14px; border-radius: 12px;
      animation: rise 0.14s ease-out;
    }
    .panel p { margin: 0 0 10px; color: var(--muted); }
    .use {
      all: unset; cursor: pointer; display: inline-block; padding: 7px 11px; border-radius: 999px;
      background: var(--accent); color: var(--bg); font: 600 12px/1 system-ui, -apple-system, sans-serif;
    }
    .use:hover, .use:focus-visible { filter: brightness(1.08); }
    @keyframes rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
    @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
    @media print { .pill, .panel { display: none !important; } }
  `;

  /* ---------- UI (inside a shadow root so page CSS can't touch it) ---------- */

  const CHEVRON = `<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  function buildUi(contents) {
    const host = document.createElement("div");
    host.id = "miar-host";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>${UI_CSS}</style>
      <div class="progress"></div>
      <div class="marker" aria-hidden="true"></div>
      <nav class="panel toc" aria-label="Contents"></nav>
      <div class="note-pop" hidden role="tooltip"><div class="note-pop-body" dir="auto"></div><div class="note-pop-tag" hidden></div></div>
      <div class="pop" hidden role="dialog" aria-label="Footnote">
        <div class="pop-body"></div>
        <button class="goto" type="button">Go to note</button>
      </div>
      <div class="panel hint" role="region" aria-label="Highlights">
        <div class="hint-head">
          <p class="hint-title">Highlights</p>
          <button type="button" class="hint-info" aria-expanded="false" aria-controls="hint-how" title="How to highlight" aria-label="How to highlight"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 7.2v4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="4.9" r="0.95" fill="currentColor"/></svg></button>
        </div>
        <div class="hint-nav">
          <p class="hint-count muted" aria-live="polite"></p>
          <div class="hint-arrows">
            <button type="button" class="hint-prev" title="Previous highlight" aria-label="Previous highlight"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 10l4.5-4.5 4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
            <button type="button" class="hint-next" title="Next highlight" aria-label="Next highlight"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 6l4.5 4.5 4.5-4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          </div>
        </div>
        <div class="hint-how" id="hint-how">
          <p>Select text on the page, then pick a colour, or press <kbd>${MARK_SHORTCUT}</kbd> to use the last colour you picked.</p>
          <p class="muted">Click a highlight to change its colour or remove it. You can name the colours on the highlights page. Highlights are saved in this browser and come back when you return to the page.</p>
        </div>
        <button type="button" class="hint-all">See all highlights, export or back up</button>
      </div>
      <div class="panel resume" hidden role="region" aria-label="Continue reading">
        <button type="button" class="resume-go">
          <span class="resume-label">Continue where you left off</span>
          <span class="resume-text" dir="auto"></span>
        </button>
        <button type="button" class="resume-close" title="Dismiss" aria-label="Dismiss">×</button>
      </div>
      <div class="mark" hidden>
        <div class="mark-row" role="toolbar" aria-label="Highlight">
          <div class="swatches">
            ${COLORS.map((c) => `<button type="button" class="sw" data-color="${c.id}"><span class="sw-dot" style="--fill:var(--miar-mark-${c.id});--line:var(--miar-mark-${c.id}-line)" aria-hidden="true"></span></button>`).join("")}
          </div>
          <span class="divider" aria-hidden="true"></span>
          <button type="button" class="mark-note-btn" aria-expanded="false" aria-controls="mark-note"><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.5h10v8l-3 3H3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M5.5 6h5M5.5 8.5h3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg><span class="mark-note-label">Note</span></button>
          <button type="button" class="mark-btn" aria-keyshortcuts="Alt+M"><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 8.5h6.6l.7-8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="mark-label">Remove</span></button>
        </div>
        <div class="mark-note" id="mark-note" hidden>
          <textarea class="mark-text" maxlength="${NOTE_MAX}" rows="3" dir="auto" placeholder="Write a note" aria-label="Note on this highlight"></textarea>
          <input class="mark-tags" type="text" maxlength="400" dir="auto" placeholder="Tags, separated by commas" aria-label="Tags for this highlight, separated by commas">
          <div class="mark-suggest" hidden aria-label="Tags used before"></div>
          <div class="mark-note-foot">
            <button type="button" class="mark-delete-note">Delete note</button>
            <span class="muted">Saved as you type</span>
            <button type="button" class="mark-done">Done</button>
          </div>
        </div>
      </div>
      <div class="bar" role="toolbar" aria-label="Reading settings">
        <button type="button" class="collapse" data-act="collapse" aria-expanded="true">
          ${CHEVRON}
          <span class="pill"><span>Reader</span><span class="dot" aria-hidden="true"></span></span>
        </button>
        <div class="content">
          <div class="tools">
            <div class="size-group">
              <button type="button" class="sq" data-act="smaller" title="Smaller text" aria-label="Smaller text">A−</button>
              <span class="size" tabindex="0" role="button" title="Text size in px. Double-click to type a size." aria-label="Text size. Press Enter or double-click to type a size."></span>
              <input class="size-input" type="text" inputmode="numeric" maxlength="2" hidden aria-label="Text size in pixels">
              <button type="button" class="sq" data-act="bigger" title="Larger text" aria-label="Larger text">A+</button>
            </div>
            <span class="divider" aria-hidden="true"></span>
            <div class="width">
              <button type="button" data-act="width" aria-haspopup="true" aria-expanded="false" title="Page width" aria-label="Page width"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 8h13M4.5 5 1.5 8l3 3M11.5 5l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
              <div class="menu" role="menu" aria-label="Page width">
                <div class="panel menu-panel">
                  <div class="menu-title">Page width</div>
                  ${WIDTHS.map((w) => `
                    <button type="button" role="menuitemradio" data-act="width-set" data-value="${w.id}">
                      <span class="menu-name">${w.label}</span>
                      <span class="menu-bar" style="width:${w.bar}px"></span>
                      <span class="menu-metric">${w.px ? w.px + " px" : "100%"}</span>
                    </button>`).join("")}
                </div>
              </div>
            </div>
            <button type="button" data-act="theme" title="Change theme"></button>
            <button type="button" data-act="toc" aria-expanded="false" title="Contents" aria-label="Contents"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="2.5" cy="3.5" r="1.1" fill="currentColor"/><circle cx="2.5" cy="12.5" r="1.1" fill="currentColor"/><path d="M5.5 3.5h8M7.5 8h6M5.5 12.5h8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button>
            ${CAN_MARK ? `<button type="button" data-act="mark" aria-expanded="false" title="Highlight selected text (${MARK_SHORTCUT})" aria-label="Highlight" aria-keyshortcuts="Alt+M"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5l4 4-6 6H3.5v-4z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M2 14.5h12" stroke="var(--miar-cur-line, var(--miar-mark-line))" stroke-width="2.5" stroke-linecap="round"/></svg></button>` : ""}
            <span class="divider" aria-hidden="true"></span>
          </div>
          <button type="button" class="switch" role="switch" aria-checked="true" data-act="toggle" title="Reader on or off (${SHORTCUT_LABEL})" aria-keyshortcuts="Alt+R">
            <span class="track" aria-hidden="true"><span class="knob"></span></span>
            <span>Reader</span>
          </button>
        </div>
      </div>`;

    const $ = (sel) => shadow.querySelector(sel);
    const els = {
      host,
      shadow,
      bar: $(".bar"),
      toc: $(".toc"),
      tocBtn: $('[data-act="toc"]'),
      pop: $(".pop"),
      popBody: $(".pop-body"),
      popGoto: $(".goto"),
      mark: $(".mark"),
      markBtn: $(".mark-btn"),
      markLabel: $(".mark-label"),
      markNoteBtn: $(".mark-note-btn"),
      markNoteLabel: $(".mark-note-label"),
      notePop: $(".note-pop"),
      notePopBody: $(".note-pop-body"),
      notePopTag: $(".note-pop-tag"),
      markNote: $(".mark-note"),
      markText: $(".mark-text"),
      markTags: $(".mark-tags"),
      markSuggest: $(".mark-suggest"),
      swatches: [...shadow.querySelectorAll(".sw")],
      markToolBtn: $('[data-act="mark"]'),
      hint: $(".hint"),
      hintInfo: $(".hint-info"),
      hintHow: $(".hint-how"),
      hintCount: $(".hint-count"),
      hintNav: $(".hint-nav"),
      hintArrows: $(".hint-arrows"),
      hintAll: $(".hint-all"),
      resume: $(".resume"),
      resumeText: $(".resume-text"),
      progress: $(".progress"),
      marker: $(".marker"),
      collapseBtn: $(".collapse"),
      themeBtn: $('[data-act="theme"]'),
      switchBtn: $('[data-act="toggle"]'),
      sizeLabel: $(".size"),
      sizeInput: $(".size-input"),
      smallerBtn: $('[data-act="smaller"]'),
      biggerBtn: $('[data-act="bigger"]'),
      widthMenu: $(".width"),
      widthBtn: $('[data-act="width"]'),
      widthOptions: [...shadow.querySelectorAll('[data-act="width-set"]')],
    };

    if (contents.length) {
      els.toc.dir = getComputedStyle(document.body).direction; // page headings keep their direction
      const title = clean(document.title || "");
      if (title) {
        const t = document.createElement("div");
        t.className = "toc-title";
        t.textContent = title;
        els.toc.append(t);
      }
      for (const item of contents) {
        const link = document.createElement("a");
        link.href = item.href;
        link.textContent = item.text;
        link.style.paddingInlineStart = 8 + item.depth * 14 + "px";
        if (item.depth >= 2) link.classList.add("minor");
        link.addEventListener("click", (e) => {
          closeMenus();
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab etc.
          const target = samePageTarget(link);
          if (!target) return;
          e.preventDefault();
          // The address shows the section, but without a new history entry: Back leaves the page
          // instead of stepping through every section visited.
          history.replaceState(history.state, "", link.hash);
          glideTo(target);
        });
        els.toc.append(link);
      }
    } else {
      els.tocBtn.remove();
      els.tocBtn = null;
    }

    // Typing a size: double-click (or Enter on) the number.
    let editing = false;
    const startEdit = () => {
      editing = true;
      els.sizeInput.value = settings.size;
      els.sizeLabel.hidden = true;
      els.sizeInput.hidden = false;
      els.sizeInput.focus();
      els.sizeInput.select();
    };
    const endEdit = (commit) => {
      if (!editing) return;
      editing = false;
      const value = parseInt(els.sizeInput.value, 10);
      els.sizeInput.hidden = true;
      els.sizeLabel.hidden = false;
      if (commit && Number.isFinite(value)) relayout(() => { settings.size = clampSize(value); });
      else apply();
    };
    els.sizeLabel.addEventListener("dblclick", startEdit);
    els.sizeLabel.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); startEdit(); }
    });
    els.sizeInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); endEdit(true); els.sizeLabel.focus(); }
      if (e.key === "Escape") { e.stopPropagation(); endEdit(false); els.sizeLabel.focus(); }
    });
    els.sizeInput.addEventListener("blur", () => endEdit(true));
    els.sizeInput.addEventListener("input", () => {
      els.sizeInput.value = els.sizeInput.value.replace(/\D/g, "");
    });

    // Keep the selection when a button is pressed, so there is still something to highlight.
    // The note box is the exception: it has to take the focus.
    els.mark.addEventListener("mousedown", (e) => { if (e.target !== els.markText && e.target !== els.markTags) e.preventDefault(); });
    els.markTags.addEventListener("input", onTagsInput);
    els.markTags.addEventListener("blur", flushNote);
    els.markTags.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); hideMarkMenu(); } });
    els.markNoteBtn.addEventListener("click", openNote);
    els.markText.addEventListener("input", onNoteInput);
    els.markText.addEventListener("blur", flushNote);
    els.markText.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); hideMarkMenu(); }
    });
    $(".mark-done").addEventListener("click", hideMarkMenu);
    // Emptying the box deletes the note when the menu closes; the highlight stays.
    $(".mark-delete-note").addEventListener("click", () => { els.markText.value = ""; hideMarkMenu(); });
    els.markBtn.addEventListener("click", () => { if (markState) actOnMark(markState); });
    for (const b of els.swatches) {
      b.addEventListener("click", () => { if (markState) actOnMark(markState, b.dataset.color); });
    }
    els.markToolBtn?.addEventListener("mousedown", (e) => e.preventDefault());
    $(".resume-go").addEventListener("click", resume);
    // The background script opens the page: a content script can't open extension pages itself.
    $(".hint-all").addEventListener("click", () => {
      closeMenus();
      Promise.resolve().then(() => api?.runtime?.sendMessage({ type: "open-highlights" })).catch(() => {});
    });
    $(".resume-close").addEventListener("click", hideResume);
    $(".hint-prev").addEventListener("click", () => jumpToMark(-1));
    $(".hint-next").addEventListener("click", () => jumpToMark(1));
    els.hintInfo.addEventListener("click", () => {
      const open = els.hintHow.hidden;
      els.hintHow.hidden = !open;
      els.hintInfo.setAttribute("aria-expanded", String(open));
    });

    els.bar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-act]");
      const act = btn?.dataset.act;
      if (!act) return;
      if (act === "width" || act === "toc" || act === "mark") hideResume(); // these open where the card sits

      if (act === "width") {
        const open = !els.widthMenu.classList.contains("open");
        closeMenus();
        els.widthMenu.classList.toggle("open", open);
        els.widthBtn.setAttribute("aria-expanded", String(open));
        return;
      }
      if (act === "toc") {
        const open = !els.toc.classList.contains("open");
        closeMenus();
        els.toc.classList.toggle("open", open);
        els.tocBtn.setAttribute("aria-expanded", String(open));
        return;
      }
      // With text selected, highlight it (or remove the highlight it is in). Otherwise open the highlights panel.
      if (act === "mark") {
        const state = selectionState();
        const open = !state && !els.hint.classList.contains("open");
        closeMenus();
        if (state) actOnMark(state);
        if (open) openHint();
        return;
      }
      if (act !== "width-set") closeMenus();

      // Settings that reflow the text keep your place; the big jumps also flash the sentence.
      if (act === "width-set") relayout(() => { settings.width = btn.dataset.value; }, { highlight: true });
      if (act === "toggle") relayout(() => { settings.enabled = !settings.enabled; }, { highlight: true });
      if (act === "smaller") relayout(() => stepSize(-1));
      if (act === "bigger") relayout(() => stepSize(1));
      if (act === "theme" || act === "collapse") {
        if (act === "theme") settings.theme = THEMES[(THEMES.indexOf(effectiveTheme()) + 1) % THEMES.length];
        if (act === "collapse") settings.collapsed = !settings.collapsed;
        apply();
        save();
      }
    });

    document.body.append(host);
    return els;
  }

  const UI_CSS = `
    /* "all" does not reset direction, so set it: the toolbar stays left-to-right on RTL pages. */
    :host { all: initial; direction: ltr; }
    [hidden] { display: none !important; }

    .progress {
      position: fixed; inset: 0 0 auto 0; height: 3px; z-index: 2147483646;
      background: var(--miar-link); transform-origin: 0 50%; transform: scaleX(0);
    }

    .bar {
      position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
      display: flex; align-items: center; padding: 4px;
      background: var(--miar-panel); color: var(--miar-fg);
      border: 1px solid var(--miar-rule); border-radius: 999px;
      box-shadow: 0 4px 18px rgb(0 0 0 / 0.12);
      font: 13px/1 system-ui, -apple-system, sans-serif;
    }
    .content { display: flex; align-items: center; animation: fade-in 0.16s ease-out; }
    .bar.collapsed .content { display: none; }
    .tools { display: flex; align-items: center; gap: 2px; }
    .bar.off .tools { display: none; }
    .divider { width: 1px; height: 18px; margin: 0 4px; background: var(--miar-rule); }

    button {
      all: unset; cursor: pointer; box-sizing: border-box;
      display: inline-flex; align-items: center; justify-content: center;
      height: 32px; padding: 0 11px; border-radius: 999px; color: var(--miar-fg);
      font: inherit; white-space: nowrap;
    }
    button:hover, button:focus-visible { background: var(--miar-rule); }
    button:disabled { opacity: 0.35; cursor: default; background: none; }

    /* Collapse arrow; when collapsed it becomes a labelled pill with a status dot. */
    .collapse { width: 32px; padding: 0; color: var(--miar-muted); gap: 6px; }
    .collapse svg { flex: none; transition: transform 0.16s ease; }
    .pill { display: none; align-items: center; gap: 7px; color: var(--miar-fg); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--miar-muted); }
    .bar:not(.off) .dot { background: var(--miar-link); }
    .bar.collapsed .collapse { width: auto; padding: 0 12px 0 9px; }
    .bar.collapsed .collapse svg { transform: rotate(180deg); }
    .bar.collapsed .pill { display: inline-flex; animation: fade-in 0.16s ease-out; }

    /* Equal boxes on both sides keep the number visually centred. */
    .size-group { display: flex; align-items: center; }
    .sq { width: 32px; padding: 0; }
    /* Note: "font" comes first, since the shorthand would otherwise reset line-height. */
    .size, .size-input {
      font: inherit; box-sizing: border-box; width: 30px; height: 26px; line-height: 26px;
      text-align: center; font-variant-numeric: tabular-nums;
    }
    .size {
      display: inline-flex; align-items: center; justify-content: center;
      color: var(--miar-muted); user-select: none; cursor: text; border-radius: 6px;
    }
    .size:hover, .size:focus-visible { background: var(--miar-rule); outline: none; color: var(--miar-fg); }
    .size-input {
      all: unset; font: inherit; box-sizing: border-box; width: 30px; height: 26px; line-height: 26px;
      text-align: center; font-variant-numeric: tabular-nums; color: var(--miar-fg);
      background: var(--miar-bg); border: 1px solid var(--miar-link); border-radius: 6px;
    }

    .switch { gap: 8px; }
    .track {
      position: relative; width: 28px; height: 16px; border-radius: 999px;
      background: var(--miar-rule); transition: background 0.15s;
      box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.08);
    }
    .knob {
      position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%;
      background: #fff; box-shadow: 0 1px 2px rgb(0 0 0 / 0.3); transition: transform 0.15s;
    }
    .switch[aria-checked="true"] .track { background: var(--miar-link); }
    .switch[aria-checked="true"] .knob { transform: translateX(12px); }

    /* Menus: short fade and lift on open. */
    .panel {
      background: var(--miar-panel); border: 1px solid var(--miar-rule); border-radius: 12px;
      box-shadow: 0 8px 28px rgb(0 0 0 / 0.16);
    }
    .width { position: relative; display: flex; }
    .menu, .toc, .hint {
      opacity: 0; visibility: hidden; pointer-events: none;
      transition: opacity 0.14s ease, transform 0.14s ease, visibility 0s linear 0.14s;
    }
    .menu {
      position: absolute; bottom: calc(100% + 10px); left: 50%;
      transform: translate(-50%, 6px);
    }
    .width.open .menu, .toc.open, .hint.open {
      opacity: 1; visibility: visible; pointer-events: auto;
      transition: opacity 0.14s ease, transform 0.14s ease, visibility 0s;
    }
    .width.open .menu { transform: translate(-50%, 0); }

    .menu-panel { display: grid; gap: 2px; padding: 6px; min-width: 200px; }
    .menu-title { padding: 6px 8px 4px; font-size: 11px; color: var(--miar-muted); }
    .menu-panel button {
      display: grid; grid-template-columns: 1fr 52px 48px; justify-content: stretch; gap: 10px;
      height: auto; padding: 8px; border-radius: 8px; text-align: left;
    }
    .menu-bar { height: 2px; border-radius: 2px; background: var(--miar-muted); justify-self: start; }
    .menu-metric { font-variant-numeric: tabular-nums; color: var(--miar-muted); font-size: 12px; text-align: right; }
    .menu-panel button[aria-checked="true"] { background: var(--miar-rule); }
    .menu-panel button[aria-checked="true"] .menu-name { font-weight: 600; }
    .menu-panel button[aria-checked="true"] .menu-bar { background: var(--miar-link); }

    .toc {
      position: fixed; right: 16px; bottom: 64px; z-index: 2147483647;
      width: min(22rem, calc(100vw - 32px)); max-height: 60vh; overflow: auto;
      padding: 8px; box-sizing: border-box;
      font: 14px/1.35 system-ui, -apple-system, sans-serif;
      transform: translateY(6px);
    }
    .toc.open { transform: translateY(0); }
    .toc a {
      display: block; padding: 6px 8px; border-radius: 6px;
      color: var(--miar-fg); text-decoration: none;
    }
    .toc a.minor { color: var(--miar-muted); }
    .toc-title {
      padding: 6px 8px 8px; margin-bottom: 4px; border-bottom: 1px solid var(--miar-rule);
      font-size: 12px; line-height: 1.35; color: var(--miar-muted);
    }
    .toc a:hover, .toc a:focus-visible { background: var(--miar-rule); }

    /* Fallback "you were here" marker for browsers without the Highlight API. */
    .marker {
      position: absolute; width: 3px; border-radius: 2px; background: rgb(255 184 0);
      opacity: 0; pointer-events: none; transition: opacity 0.4s ease;
    }
    .marker.on { opacity: 1; transition: none; }

    .pop {
      position: absolute; z-index: 2147483647; box-sizing: border-box;
      width: max-content; max-width: min(28rem, calc(100vw - 16px));
      padding: 14px 16px 10px;
      background: var(--miar-panel); color: var(--miar-fg);
      border: 1px solid var(--miar-rule); border-radius: 10px;
      box-shadow: 0 8px 28px rgb(0 0 0 / 0.18);
      font: 16px/1.5 var(--miar-serif);
    }
    .pop a { color: var(--miar-link); }
    .pop .goto {
      display: block; height: auto; margin-top: 8px; padding: 4px 0;
      font: 12px/1 system-ui, sans-serif; color: var(--miar-muted);
    }
    .pop .goto:hover { background: none; color: var(--miar-link); }

    /* "Continue where you left off", shown on arrival when a reading position was saved for this page. */
    .resume {
      position: fixed; right: 16px; bottom: 64px; z-index: 2147483646;
      display: flex; align-items: flex-start; gap: 2px; padding: 4px;
      width: min(21rem, calc(100vw - 32px)); box-sizing: border-box;
      font: 13px/1.4 system-ui, -apple-system, sans-serif;
      animation: rise 0.16s ease-out;
    }
    .resume-go {
      flex: 1; min-width: 0; height: auto; padding: 8px 10px; border-radius: 8px;
      display: flex; flex-direction: column; align-items: flex-start; gap: 3px;
      white-space: normal; text-align: start;
    }
    .resume-label { font-weight: 600; }
    .resume-label::after { content: " ↓"; color: var(--miar-link); }
    .resume-text {
      color: var(--miar-muted); font: italic 14px/1.4 var(--miar-serif); width: 100%;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
    }
    .resume-close { width: 28px; height: 28px; padding: 0; border-radius: 6px; color: var(--miar-muted); font-size: 17px; }

    /* The highlights panel, opened from the toolbar button when nothing is selected. */
    .hint {
      position: fixed; right: 16px; bottom: 64px; z-index: 2147483647;
      width: min(19rem, calc(100vw - 32px)); padding: 12px 14px; box-sizing: border-box;
      color: var(--miar-fg); font: 13px/1.45 system-ui, -apple-system, sans-serif;
      transform: translateY(6px);
    }
    .hint.open { transform: translateY(0); }
    .hint p { margin: 0 0 6px; }
    .hint p.muted { color: var(--miar-muted); }
    .hint .hint-all {
      height: auto; padding: 2px 0; border-radius: 0; color: var(--miar-link); font-weight: 600;
    }
    .hint .hint-all:hover, .hint .hint-all:focus-visible { background: none; text-decoration: underline; }
    .hint .hint-title { font-weight: 600; margin: 0; }
    .hint-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 0 6px; }
    .hint .hint-info { width: 26px; height: 26px; padding: 0; margin: -4px -6px -4px 0; color: var(--miar-muted); }
    .hint .hint-info[aria-expanded="true"] { color: var(--miar-fg); background: var(--miar-rule); }
    .hint-how { margin: 4px 0 6px; padding-top: 6px; border-top: 1px solid var(--miar-rule); }
    .hint-nav[hidden] + .hint-how { margin-top: 0; padding-top: 0; border-top: 0; }
    .hint-nav { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 0 4px; }
    .hint-nav .hint-count { margin: 0; }
    .hint-arrows { display: flex; gap: 2px; margin-right: -6px; }
    .hint .hint-arrows button { width: 30px; height: 30px; padding: 0; }
    .hint kbd {
      font: 12px/1 system-ui, -apple-system, sans-serif; padding: 2px 5px; border-radius: 4px;
      border: 1px solid var(--miar-rule); background: var(--miar-bg);
    }

    /* Floating menu over a selection or a clicked highlight: colour swatches, and Remove on a highlight. */
    /* Built like the toolbar: a pill (a 12px card while writing a note), pill buttons with a grey pill on
       hover, groups split by a divider, and the same short rise when it opens and fall when it closes. */
    .mark {
      position: absolute; z-index: 2147483647; padding: 3px; box-sizing: border-box;
      background: var(--miar-panel); border: 1px solid var(--miar-rule); border-radius: 999px;
      box-shadow: 0 4px 18px rgb(0 0 0 / 0.12);
      font: 13px/1 system-ui, -apple-system, sans-serif;
      animation: rise 0.14s ease-out;
    }
    .mark-row { display: flex; align-items: center; gap: 2px; }
    .mark-row .divider { margin: 0 3px; }
    .swatches { display: flex; align-items: center; }
    .mark .sw { position: relative; width: 30px; height: 30px; padding: 0; }
    /* Each dot is filled with the highlight's own colour (translucent, as on the page), with a hairline ring
       in the stronger shade so the pale ones still show against the menu. */
    .sw-dot {
      width: 17px; height: 17px; border-radius: 50%; box-sizing: border-box;
      background: var(--fill); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--line) 65%, transparent);
      transition: transform 0.12s ease;
    }
    /* The colour Alt+M uses, or the colour of the highlight being changed: a ring around the dot. */
    .sw.current .sw-dot {
      box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--line) 65%, transparent), 0 0 0 2px var(--miar-panel), 0 0 0 3px var(--miar-fg);
    }
    /* No grey behind a dot on hover (it dulls the translucent colour); the dot grows a little instead. */
    .mark .sw:hover, .mark .sw:focus-visible { background: none; }
    .sw:hover .sw-dot, .sw:focus-visible .sw-dot { transform: scale(1.15); }
    /* The colour's name in a small label just above the dot under the pointer (or with keyboard focus). */
    .sw::after {
      content: attr(data-name); position: absolute; bottom: calc(100% + 7px); left: 50%;
      transform: translate(-50%, 3px);
      padding: 4px 8px; border-radius: 999px; background: var(--miar-fg); color: var(--miar-panel);
      font: 500 12px/1.2 system-ui, -apple-system, sans-serif; white-space: nowrap;
      pointer-events: none; opacity: 0; transition: opacity 0.12s ease, transform 0.12s ease;
    }
    .sw:hover::after, .sw:focus-visible::after { opacity: 1; transform: translate(-50%, 0); }
    .mark .mark-note-btn, .mark .mark-btn { height: 30px; gap: 6px; padding: 0 11px; }
    .mark .mark-note-btn { padding-left: 9px; }
    /* While writing a note: the pill becomes a card, Note steps aside, Remove highlight moves to the end. */
    .mark.noting { border-radius: 12px; width: min(21rem, calc(100vw - 16px)); }
    .mark.noting .mark-note-btn, .mark.noting .mark-row .divider { display: none; }
    .mark.noting .mark-btn { margin-left: auto; color: var(--miar-muted); }
    .mark-note { padding: 4px 3px 0; animation: unfold 0.16s ease-out; }
    .mark-text {
      display: block; width: 100%; box-sizing: border-box; min-height: 64px; max-height: 50vh; resize: none;
      margin: 0; padding: 8px 10px; border: 1px solid var(--miar-rule); border-radius: 8px;
      background: var(--miar-bg); color: var(--miar-fg); font: 14px/1.45 system-ui, -apple-system, sans-serif;
    }
    .mark-text:focus { outline: 2px solid var(--miar-link); outline-offset: -1px; }
    .mark-text::placeholder { color: var(--miar-muted); }
    .mark-tags {
      display: block; width: 100%; box-sizing: border-box; height: 32px; margin: 6px 0 0; padding: 0 12px;
      border: 1px solid var(--miar-rule); border-radius: 999px; background: var(--miar-bg); color: var(--miar-fg);
      font: 13px/1 system-ui, -apple-system, sans-serif;
    }
    .mark-tags:focus { outline: 2px solid var(--miar-link); outline-offset: -1px; }
    .mark-tags::placeholder { color: var(--miar-muted); }
    /* Tags used before: click one to add it. */
    .mark-suggest { display: flex; flex-wrap: wrap; gap: 4px; padding: 6px 2px 0; }
    .mark-suggest .tag-suggest { height: auto; padding: 3px 9px; }
    .mark-suggest .tag-suggest:hover, .mark-suggest .tag-suggest:focus-visible { background: var(--miar-muted); color: var(--miar-panel); }
    .mark-suggest .tag-suggest::before { content: "+ "; color: inherit; opacity: 0.6; }
    .mark-note-foot { display: flex; align-items: center; gap: 2px; padding: 4px 0 0; font-size: 12px; }
    .mark-note-foot .muted { margin: 0 6px 0 auto; color: var(--miar-muted); }
    .mark-note-foot button { height: 28px; padding: 0 11px; }
    .mark-note-foot .mark-done { font-weight: 600; }
    .mark-note-foot .mark-delete-note { color: var(--miar-muted); }

    /* A highlight's note, shown while the pointer is over the highlight. Styled like the footnote popover. */
    .note-pop {
      position: absolute; z-index: 2147483646; box-sizing: border-box;
      width: max-content; max-width: min(24rem, calc(100vw - 16px)); max-height: 40vh; overflow: auto;
      padding: 10px 14px; background: var(--miar-panel); color: var(--miar-fg);
      border: 1px solid var(--miar-rule); border-radius: 10px; box-shadow: 0 8px 28px rgb(0 0 0 / 0.18);
      font: 15.5px/1.5 var(--miar-serif); overflow-wrap: anywhere;
      animation: rise 0.14s ease-out;
    }
    .note-pop-body { white-space: pre-wrap; }
    /* Under the note: the colour's name with its dot, then the tags as small grey pills. */
    .note-pop-tag {
      display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: 8px; padding-top: 7px; border-top: 1px solid var(--miar-rule);
      font: 12.5px/1.3 system-ui, -apple-system, sans-serif; color: var(--miar-muted);
    }
    .note-pop-tag.alone { margin-top: 0; padding-top: 0; border-top: 0; }
    .pop-color { display: inline-flex; align-items: center; gap: 6px; }
    .pop-color::before { content: ""; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--line); }
    .pop-tag, .tag-suggest { padding: 2px 8px; border-radius: 999px; background: var(--miar-rule); color: var(--miar-fg); font: 12px/1.4 system-ui, -apple-system, sans-serif; }
    /* Closing: the menu and the note card fade and drop back the way they came (see hideEl). */
    .leaving { animation: fall 0.12s ease-in forwards !important; pointer-events: none; }
    .hint-how:not([hidden]) { animation: unfold 0.16s ease-out; }
    @keyframes rise { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
    @keyframes fall { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateY(4px); } }
    @keyframes unfold { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }

    @keyframes fade-in { from { opacity: 0; transform: translateX(4px); } to { opacity: 1; transform: none; } }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition: none !important; animation: none !important; }
    }
  `;
})();
