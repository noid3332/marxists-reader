// Export formats for the highlights page that need no special software: plain text, formatted text
// for pasting (HTML), and a Word document (.docx). Each takes the list the page shows:
// [{ title, url, marks: [{ exact, color, label }] }], where label is the colour's name, or "" if it has none. The .docx is built here, as a small uncompressed ZIP of
// WordprocessingML files, so the extension needs no library and no extra permission.
(() => {
  "use strict";

  const squash = (s) => String(s).replace(/\s+/g, " ").trim();
  const NOTE = (date) => `Exported from Marxists Internet Archive Reader on ${date}.`;
  // Border colours for quotes in the Word document, matching the light theme's --miar-mark-*-line.
  const LINES = { yellow: "E6B422", green: "4F9D45", blue: "3B7DD8", pink: "D9577F", purple: "8A63D2" };

  /* ---------- Plain text ---------- */

  function toText(list, date) {
    const lines = ["Highlights", NOTE(date), ""];
    for (const p of list) {
      lines.push("", p.title, p.url, "");
      for (const r of p.marks) {
        lines.push(squash(r.exact));
        if (r.label) lines.push(`[${r.label}]`);
        lines.push("");
      }
    }
    // The byte order mark helps older Windows editors read non-Latin text as UTF-8.
    return "﻿" + lines.join("\n");
  }

  /* ---------- Formatted text for the clipboard ---------- */

  const html = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  function toHtml(list, date) {
    const out = [`<h1>Highlights</h1>`, `<p style="color:#6a6a64">${html(NOTE(date))}</p>`];
    for (const p of list) {
      out.push(`<h2 dir="auto"><a href="${html(p.url)}">${html(p.title)}</a></h2>`);
      for (const r of p.marks) {
        out.push(`<blockquote dir="auto">${html(squash(r.exact))}</blockquote>`);
        if (r.label) out.push(`<p dir="auto"><em>${html(r.label)}</em></p>`);
      }
    }
    return out.join("\n");
  }

  /* ---------- Word document ---------- */

  const enc = new TextEncoder();
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // A ZIP archive with every file stored uncompressed, which is all a .docx needs.
  function zip(files, type) {
    const now = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const day = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const data = enc.encode(f.data);
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true); // version needed
      local.setUint16(6, 0x0800, true); // names are UTF-8
      local.setUint16(10, time, true);
      local.setUint16(12, day, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      parts.push(new Uint8Array(local.buffer), name, data);

      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true);
      cd.setUint16(4, 20, true);
      cd.setUint16(6, 20, true);
      cd.setUint16(8, 0x0800, true);
      cd.setUint16(12, time, true);
      cd.setUint16(14, day, true);
      cd.setUint32(16, crc, true);
      cd.setUint32(20, data.length, true);
      cd.setUint32(24, data.length, true);
      cd.setUint16(28, name.length, true);
      cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const size = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type });
  }

  // XML text: escape markup characters and drop control characters XML doesn't allow.
  const xml = (s) => String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  // Right-to-left when the first letter is Hebrew, Arabic, Persian, Urdu and so on.
  const isRtl = (s) => /^[^\p{L}]*[֐-ࣿיִ-﷿ﹰ-﻿]/u.test(s);

  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

  const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W}">
<w:docDefaults>
<w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="Georgia" w:cs="Times New Roman"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault>
</w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="60"/></w:pPr><w:rPr><w:sz w:val="48"/><w:szCs w:val="48"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="400" w:after="40"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Source"><w:name w:val="Source"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:after="200"/></w:pPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:color w:val="6A6A64"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="E6B422"/></w:pBdr><w:ind w:left="240"/><w:spacing w:after="220"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Label"><w:name w:val="Label"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="240"/><w:spacing w:after="220"/></w:pPr><w:rPr><w:i/><w:iCs/><w:color w:val="6A6A64"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="9B1C1C"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`;

  function toDocx(list, date) {
    const links = [];
    const run = (text, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
    const para = (style, text, { link, border, after } = {}) => {
      const rtl = isRtl(text);
      let inner = run(text, rtl ? "<w:rtl/>" : "");
      if (link) {
        const id = `rLink${links.length + 1}`;
        links.push({ id, url: link });
        inner = `<w:hyperlink r:id="${id}">${run(text, `<w:rStyle w:val="Hyperlink"/>${rtl ? "<w:rtl/>" : ""}`)}</w:hyperlink>`;
      }
      // A border here replaces the Quote style's yellow one with the highlight's own colour.
      const bdr = border ? `<w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="${border}"/></w:pBdr>` : "";
      const spacing = after !== undefined ? `<w:spacing w:after="${after}"/>` : "";
      // Child order in w:pPr is fixed by the schema: pStyle, pBdr, bidi, spacing.
      return `<w:p><w:pPr><w:pStyle w:val="${style}"/>${bdr}${rtl ? "<w:bidi/>" : ""}${spacing}</w:pPr>${inner}</w:p>`;
    };

    const body = [para("Title", "Highlights"), para("Source", NOTE(date))];
    for (const p of list) {
      body.push(para("Heading2", p.title), para("Source", p.url, { link: p.url }));
      for (const r of p.marks) {
        // With a colour name under it, the quote keeps close to its label.
        body.push(para("Quote", squash(r.exact), { border: LINES[r.color] || LINES.yellow, after: r.label ? 40 : undefined }));
        if (r.label) body.push(para("Label", r.label));
      }
    }

    const files = [
      { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>` },
      { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rDoc" Type="${R}/officeDocument" Target="word/document.xml"/>
</Relationships>` },
      { name: "word/_rels/document.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rStyles" Type="${R}/styles" Target="styles.xml"/>
${links.map((l) => `<Relationship Id="${l.id}" Type="${R}/hyperlink" Target="${xml(l.url)}" TargetMode="External"/>`).join("\n")}
</Relationships>` },
      { name: "word/document.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>
${body.join("\n")}
<w:sectPr><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>
</w:body></w:document>` },
      { name: "word/styles.xml", data: STYLES },
    ];
    return zip(files, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  }

  globalThis.MiarExport = { toText, toHtml, toDocx };
})();
