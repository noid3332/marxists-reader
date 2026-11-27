(() => {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  const root = document.documentElement;
  if (!root) return;

  // theme null = follow the system
  const DEFAULTS = { enabled: true, size: 19, width: "medium", theme: null, collapsed: false };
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

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || "");
  const SHORTCUT_LABEL = isMac ? "⌥R" : "Alt+R";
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

  function init() {
    if (!document.body || document.getElementById("miar-host")) return;
    // Library and index pages stay untouched, apart from a small standby pill.
    if (!isArticle()) {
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
    apply();

    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", hidePop);
    darkQuery.addEventListener("change", () => { if (!settings.theme) apply(); });
    onScroll();
  }

  function onKey(e) {
    if (e.key === "Escape") {
      hidePop();
      closeMenus();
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
  }

  /* ---------- Keeping your place across layout changes ---------- */

  // Change a setting that reflows the text, then scroll so the word you were reading stays put.
  function relayout(change, { highlight = false } = {}) {
    const anchor = captureAnchor();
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
      (note.anchor || note).scrollIntoView({ behavior: "smooth", block: "center" });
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
  }

  function onClick(e) {
    if (!ui) return;
    const path = e.composedPath();
    if (path.includes(ui.pop) || path.includes(ui.bar) || path.includes(ui.toc)) return;
    closeMenus();
    if (!settings.enabled) return;

    const a = e.target.closest?.("a.miar-ref");
    const plain = e.button === 0 && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
    if (a && plain) {
      e.preventDefault();
      if (activeRef === a && !ui.pop.hidden) hidePop();
      else showPop(a);
      return;
    }
    hidePop();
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
    let hs = [...document.body.querySelectorAll("h1, h2, h3, h4, h5")].filter((h) => h.textContent.trim());

    // 1. The page header: headings before the first real paragraph usually hold the author,
    //    the work's title and dates. Keep only the ones that read like sections, plus the last
    //    one right before the text (normally the opening section's title), unless it's a date or a byline.
    hs = hs.filter((h) => hasLetters(h.textContent));
    const firstText = [...document.body.querySelectorAll("p, dd, blockquote")].find(isBodyParagraph) || firstTextBlock();
    if (firstText) {
      const header = hs.filter((h) => h.compareDocumentPosition(firstText) & Node.DOCUMENT_POSITION_FOLLOWING);
      const last = header[header.length - 1];
      const drop = new Set(header.filter((h) => {
        const t = clean(h.textContent);
        if (isDateLine(t) || isByline(t)) return true;
        if (SECTION_LIKE.test(t)) return false;
        return h !== last;
      }));
      hs = hs.filter((h) => !drop.has(h) && !isDateLine(clean(h.textContent)));
    }

    // 2. Split headings: "SECTION 1" directly followed by "THE TWO FACTORS…" become one entry.
    const items = [];
    for (let i = 0; i < hs.length; i += 1) {
      const h = hs[i];
      const next = hs[i + 1];
      let text = clean(h.textContent);
      let levelTag = h.tagName;
      if (next && SPLIT_LABEL.test(text) && nextElementIs(h, next)) {
        text = `${text.replace(/[.:]\s*$/, "")}: ${clean(next.textContent)}`;
        levelTag = next.tagName;
        i += 1;
      }
      items.push({ h, text, levelTag });
    }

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
    const total = textWeight(document.body.textContent);
    for (const q of document.body.querySelectorAll("blockquote, .quoteb, .indentb, .quote")) {
      if (textWeight(q.textContent) > total * 0.5) q.classList.add("miar-unquote");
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
      <div class="pop" hidden role="dialog" aria-label="Footnote">
        <div class="pop-body"></div>
        <button class="goto" type="button">Go to note</button>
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
            <button type="button" data-act="toc" aria-expanded="false" title="Contents" aria-label="Contents"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M2.5 8h11M2.5 12h7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button>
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
      bar: $(".bar"),
      toc: $(".toc"),
      tocBtn: $('[data-act="toc"]'),
      pop: $(".pop"),
      popBody: $(".pop-body"),
      popGoto: $(".goto"),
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
        link.addEventListener("click", () => closeMenus());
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

    els.bar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-act]");
      const act = btn?.dataset.act;
      if (!act) return;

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
    .menu, .toc {
      opacity: 0; visibility: hidden; pointer-events: none;
      transition: opacity 0.14s ease, transform 0.14s ease, visibility 0s linear 0.14s;
    }
    .menu {
      position: absolute; bottom: calc(100% + 10px); left: 50%;
      transform: translate(-50%, 6px);
    }
    .width.open .menu, .toc.open {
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

    @keyframes fade-in { from { opacity: 0; transform: translateX(4px); } to { opacity: 1; transform: none; } }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition: none !important; animation: none !important; }
    }
  `;
})();
