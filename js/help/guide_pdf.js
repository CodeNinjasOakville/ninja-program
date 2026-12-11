// The user guide as a PDF, made from help/guide.md with pdf-lib (globalThis.PDFLib).
// Used by the Help page's "Download PDF" button and by tools/build_guide_pdf.mjs, which saves
// help/Ninja-Program-Guide.pdf in the project. Same guide in, same PDF out.

import { parseGuide } from "./guide_doc.js";

const PAGE_W = 612, PAGE_H = 792;             // US Letter, in points
const MARGIN = 60;
const TEXT_W = PAGE_W - 2 * MARGIN;
const BOTTOM = MARGIN + 24;                   // room for the footer
const INK = [0.11, 0.13, 0.2];
const MUTED = [0.42, 0.45, 0.5];
const ACCENT = [0.23, 0.36, 0.86];
const TIP_BG = [0.93, 0.95, 1];
const FIXED_DATE = new Date("2026-01-01T00:00:00Z");   // so the same guide always gives the same file

// The PDF's built-in fonts can't draw symbols or emoji; say in words what the app's buttons show.
const SYMBOLS = [
  [/🎁/g, "(gift button)"], [/🎓/g, "(certificate button)"], [/✎/g, "(pencil button)"],
  [/✖/g, "(X button)"], [/⬇/g, "(download button)"], [/💬\s*/g, ""], [/[✔✓]\s*/g, ""],
  [/↩\s*/g, ""], [/\s*[▾▴]/g, ""], [/\s*↗/g, ""], [/→/g, "->"], [/−/g, "-"], [/⚠\s*/g, ""],
];

export function pdfSafe(font, text) {
  let t = String(text);
  SYMBOLS.forEach(([re, words]) => { t = t.replace(re, words); });
  let out = "";
  for (const ch of t) {
    try { font.encodeText(ch); out += ch; } catch (_) { /* anything else the font lacks is left out */ }
  }
  return out;
}

/**
 * Builds the PDF. options.subject is written into the file's properties (the build script puts the
 * guide's fingerprint there so the tests can tell when the saved PDF is out of date).
 * Returns the PDF bytes.
 */
export async function buildGuidePdf(markdown, options = {}) {
  const PDFLib = options.PDFLib || globalThis.PDFLib;
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const guide = parseGuide(markdown);
  const doc = await PDFDocument.create();
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    code: await doc.embedFont(StandardFonts.Courier),
  };
  const color = (c) => rgb(c[0], c[1], c[2]);
  const fontOf = (run) => (run.code ? fonts.code : run.bold ? fonts.bold : fonts.regular);

  // ---- Laying out text: runs of (font, text) wrapped into lines of words.
  function words(runs) {
    const out = [];
    runs.forEach((run) => {
      const font = fontOf(run);
      pdfSafe(font, run.text).split(/(\s+)/).forEach((piece) => {
        if (!piece) return;
        if (/^\s+$/.test(piece)) out.push({ space: true });
        else out.push({ text: piece, font });
      });
    });
    return out;
  }
  function wrap(runs, size, width) {
    const lines = [];
    let line = [], lineW = 0, pendingSpace = false;
    words(runs).forEach((w) => {
      if (w.space) { pendingSpace = line.length > 0; return; }
      const ww = w.font.widthOfTextAtSize(w.text, size);
      const sp = pendingSpace ? fonts.regular.widthOfTextAtSize(" ", size) : 0;
      if (line.length && lineW + sp + ww > width) { lines.push(line); line = []; lineW = 0; }
      else if (pendingSpace && line.length) { line.push({ gap: sp }); lineW += sp; }
      line.push({ ...w, w: ww });
      lineW += ww;
      pendingSpace = false;
    });
    if (line.length) lines.push(line);
    return lines;
  }

  // ---- Pages
  let page, y;
  const pages = [];
  function newPage() {
    page = doc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    y = PAGE_H - MARGIN;
  }
  const room = (h) => { if (y - h < BOTTOM) newPage(); };

  function drawLine(line, x, size, c) {
    line.forEach((piece) => {
      if (piece.gap) { x += piece.gap; return; }
      page.drawText(piece.text, { x, y, size, font: piece.font, color: color(c) });
      x += piece.w;
    });
  }
  function paragraph(runs, { size = 10.5, x = MARGIN, width = TEXT_W, c = INK, after = 7, lead = 1.38 } = {}) {
    wrap(runs, size, width).forEach((line) => {
      room(size * lead);
      y -= size;
      drawLine(line, x, size, c);
      y -= size * (lead - 1);
    });
    y -= after;
  }
  function list(block, size = 10.5) {
    block.items.forEach((item, i) => {
      const marker = block.type === "ol" ? `${i + 1}.` : "•";
      const lines = wrap(item.runs, size, TEXT_W - 18);
      lines.forEach((line, n) => {
        room(size * 1.38);
        y -= size;
        if (n === 0) page.drawText(marker, { x: MARGIN + 2, y, size, font: fonts.regular, color: color(INK) });
        drawLine(line, MARGIN + 18, size, INK);
        y -= size * 0.38;
      });
      item.sub.forEach((sub) => {
        wrap(sub, size, TEXT_W - 36).forEach((line, n) => {
          room(size * 1.38);
          y -= size;
          if (n === 0) page.drawText("–", { x: MARGIN + 22, y, size, font: fonts.regular, color: color(MUTED) });
          drawLine(line, MARGIN + 34, size, INK);
          y -= size * 0.38;
        });
      });
      y -= 2;
    });
    y -= 6;
  }
  function tip(runs) {
    const size = 10;
    const lines = wrap(runs, size, TEXT_W - 24);
    const h = lines.length * size * 1.38 + 14;
    room(h);
    page.drawRectangle({ x: MARGIN, y: y - h, width: TEXT_W, height: h, color: color(TIP_BG) });
    page.drawRectangle({ x: MARGIN, y: y - h, width: 3, height: h, color: color(ACCENT) });
    y -= 7;
    lines.forEach((line) => { y -= size; drawLine(line, MARGIN + 14, size, INK); y -= size * 0.38; });
    y -= 7 + 9;
  }
  function blocks(list_) {
    list_.forEach((b) => {
      if (b.type === "p") paragraph(b.runs);
      else if (b.type === "tip") tip(b.runs);
      else list(b);
    });
  }

  // ---- Cover + contents. The contents' page numbers are only known after the rest is laid out,
  // so its pages are reserved now and filled in at the end.
  newPage();
  y -= 120;
  paragraph([{ text: guide.title || "User Guide", bold: true }], { size: 28, c: ACCENT, after: 14 });
  blocks(guide.intro);
  const tocEntries = [];
  guide.chapters.forEach((ch) => {
    tocEntries.push({ title: ch.title, chapter: true, ref: ch });
    ch.topics.forEach((t) => tocEntries.push({ title: t.title, ref: t }));
  });
  const TOC_LINE = 15;
  const tocPerPage = Math.floor((PAGE_H - MARGIN - 40 - BOTTOM) / TOC_LINE);
  const tocPages = Math.ceil(tocEntries.length / tocPerPage);
  const tocPageObjs = [];
  for (let i = 0; i < tocPages; i++) { newPage(); tocPageObjs.push(page); }

  // ---- The chapters
  const pageOf = new Map();
  guide.chapters.forEach((ch) => {
    newPage();
    pageOf.set(ch, pages.length);
    paragraph([{ text: ch.title, bold: true }], { size: 20, c: ACCENT, after: 4 });
    page.drawRectangle({ x: MARGIN, y: y, width: TEXT_W, height: 1.2, color: color(ACCENT) });
    y -= 16;
    ch.topics.forEach((t) => {
      room(14 * 1.3 + 40);   // keep a heading with at least a couple of lines of its text
      y -= 4;
      pageOf.set(t, pages.length);
      paragraph([{ text: t.title, bold: true }], { size: 13.5, after: 4 });
      blocks(t.blocks);
    });
  });

  // ---- Fill in the contents
  tocPageObjs.forEach((p, i) => {
    page = p;
    y = PAGE_H - MARGIN;
    if (i === 0) { paragraph([{ text: "Contents", bold: true }], { size: 20, c: ACCENT, after: 10 }); }
    else y -= 40;
    tocEntries.slice(i * tocPerPage, (i + 1) * tocPerPage).forEach((entry) => {
      const font = entry.chapter ? fonts.bold : fonts.regular;
      const size = entry.chapter ? 11 : 10;
      const x = entry.chapter ? MARGIN : MARGIN + 16;
      const num = String(pageOf.get(entry.ref));
      y -= TOC_LINE;
      const title = pdfSafe(font, entry.title);
      page.drawText(title, { x, y, size, font, color: color(entry.chapter ? INK : INK) });
      const numW = font.widthOfTextAtSize(num, size);
      const dotsFrom = x + font.widthOfTextAtSize(title, size) + 6;
      const dotsTo = PAGE_W - MARGIN - numW - 6;
      const dotW = fonts.regular.widthOfTextAtSize(".", size);
      if (dotsTo > dotsFrom) {
        page.drawText(".".repeat(Math.floor((dotsTo - dotsFrom) / dotW)), { x: dotsFrom, y, size, font: fonts.regular, color: color(MUTED) });
      }
      page.drawText(num, { x: PAGE_W - MARGIN - numW, y, size, font, color: color(INK) });
    });
  });

  // ---- Footer on every page but the cover
  const footTitle = pdfSafe(fonts.regular, guide.title || "User Guide");
  pages.forEach((p, i) => {
    if (i === 0) return;
    const label = `Page ${i + 1} of ${pages.length}`;
    p.drawText(footTitle, { x: MARGIN, y: MARGIN - 20, size: 8.5, font: fonts.regular, color: color(MUTED) });
    p.drawText(label, { x: PAGE_W - MARGIN - fonts.regular.widthOfTextAtSize(label, 8.5), y: MARGIN - 20, size: 8.5, font: fonts.regular, color: color(MUTED) });
  });

  doc.setTitle(guide.title || "User Guide");
  doc.setAuthor("Ninja Program");
  doc.setSubject(options.subject || "How to use the Ninja Program");
  doc.setCreator("Ninja Program");
  doc.setProducer("Ninja Program");
  doc.setCreationDate(options.date || FIXED_DATE);
  doc.setModificationDate(options.date || FIXED_DATE);
  return doc.save();
}
