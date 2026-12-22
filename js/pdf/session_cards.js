// JR session cards: a quick paper summary of one JR class for the parent. 6 cards per US-Letter
// page (2 x 3) filling the whole page: no gaps between cards, so you cut along the card borders,
// and only the thin edge most printers can't print on. Each card has the ninja logo, the Ninja's name (or a line to
// write it on), three faces to circle for how they felt, lines for what they did and a note for
// the parent, and tick boxes for the main skills of the JR skills checklist.
// Names are printed like totem tags: first name + initials, never a full last name.

import { loadAsset } from "../lib/assets.js";
import { tagName } from "./totem_tags.js";

const INCH = 72;
const PAGE = [612, 792];
const MARGIN = 0.2 * INCH;     // the edge most printers can't print on; everything inside is cards
const COLUMNS = 2;
const ROWS = 3;
const PER_PAGE = COLUMNS * ROWS;
// The card is laid out at this size and then scaled up to fill its share of the page, so the
// writing, faces and tick boxes all get bigger together.
const BASE_W = 267;
export const MAX_SKILLS = 12;  // 3 columns x 4 rows fit on a card
export const MAX_PAGES = 20;

// The skills a card shows when nobody picked any: these names from the JR skills checklist, in this
// order, if they are on it (else the first skills of the list).
export const DEFAULT_CARD_SKILLS = [
  "CodeSpark", "MakeCode Arcade", "Loops", "Conditionals (if / else)", "Circuits", "Explaining their work",
  "Reading", "Reading out loud with confidence", "Counting", "Addition & subtraction",
  "Working independently", "Positive mindset",
];

/** The skills to print: the ones asked for that are on the checklist, else the defaults; at most 12. */
export function cardSkills(allSkills, picked) {
  const labels = (allSkills || []).map((s) => (typeof s === "string" ? s : s.label));
  const byLower = new Map(labels.map((l) => [l.toLowerCase(), l]));
  const pick = (list) => [...new Set((list || []).map((l) => byLower.get(String(l).trim().toLowerCase())).filter(Boolean))];
  let out = pick(picked);
  if (!out.length) out = pick(DEFAULT_CARD_SKILLS);
  if (!out.length) out = labels.slice();
  return out.slice(0, MAX_SKILLS);
}

const hex = (rgb, h) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);

/** Text the standard PDF font can write (anything else becomes "?"). */
function safe(font, text) {
  let out = "";
  for (const ch of String(text || "")) { try { font.encodeText(ch); out += ch; } catch (_) { out += "?"; } }
  return out;
}

/** Largest size (up to max) at which text fits in width; below min it is cut short with "...". */
function fit(font, text, width, max, min) {
  let size = max;
  while (size > min && font.widthOfTextAtSize(text, size) > width) size -= 0.25;
  if (font.widthOfTextAtSize(text, size) <= width) return { text, size };
  let cut = text;
  while (cut.length > 1 && font.widthOfTextAtSize(cut + "...", size) > width) cut = cut.slice(0, -1);
  return { text: cut.trimEnd() + "...", size };
}

// A rounded rectangle as an SVG path (pdf-lib draws SVG paths with y pointing down from (x, y)).
function roundRect(w, h, r) {
  return `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`;
}

/**
 * names: Ninjas to print a card for (blank cards are added to fill the last page).
 * pages: how many pages of blank cards when there are no names.
 * skills: skill names for the tick boxes (see cardSkills). portal: where parents see the checklist.
 */
export async function generateSessionCardsPdf({ names = [], pages = 1, skills = [], portal = "", title = "" } = {}) {
  const { PDFDocument, StandardFonts, rgb, LineCapStyle, pushGraphicsState, popGraphicsState, concatTransformationMatrix } = globalThis.PDFLib;
  const printed = (names || []).map(tagName).filter(Boolean);
  const blankPages = Math.min(MAX_PAGES, Math.max(1, Math.floor(Number(pages) || 1)));
  const total = printed.length ? Math.ceil(printed.length / PER_PAGE) * PER_PAGE : blankPages * PER_PAGE;
  const skillList = (skills || []).slice(0, MAX_SKILLS);

  const out = await PDFDocument.create();
  out.setTitle(title || "JR Session Cards");
  const font = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const logo = await out.embedPng(await loadAsset("assets/unnamed.png"));

  const C = {
    navy: hex(rgb, "#14213d"), blue: hex(rgb, "#1f9bde"), sky: hex(rgb, "#bfe6fb"), ink: hex(rgb, "#1c2233"),
    grey: hex(rgb, "#6b7280"), line: hex(rgb, "#c7ccd6"), tint: hex(rgb, "#eef7fd"),
    white: rgb(1, 1, 1), face: hex(rgb, "#ffd84d"), faceEdge: hex(rgb, "#d4a514"),
    great: hex(rgb, "#2f9e44"), okay: hex(rgb, "#e8a317"), tough: hex(rgb, "#3b82c4"),
  };

  const cellW = (PAGE[0] - 2 * MARGIN) / COLUMNS;
  const cellH = (PAGE[1] - 2 * MARGIN) / ROWS;
  const SCALE = cellW / BASE_W;
  const W = BASE_W;
  const H = cellH / SCALE;
  const PAD = 10;

  const text = (page, s, x, y, size, f = font, color = C.ink) => page.drawText(safe(f, s), { x, y, size, font: f, color });
  const writeLine = (page, x1, x2, y) => page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: 0.6, color: C.line });

  function face(page, cx, cy, r, mood, color, label) {
    page.drawCircle({ x: cx, y: cy, size: r, color: C.face, borderColor: C.faceEdge, borderWidth: 0.8 });
    const eyeY = cy + r * 0.25;
    page.drawEllipse({ x: cx - r * 0.35, y: eyeY, xScale: r * 0.11, yScale: r * 0.16, color: C.ink });
    page.drawEllipse({ x: cx + r * 0.35, y: eyeY, xScale: r * 0.11, yScale: r * 0.16, color: C.ink });
    const m = r * 0.5;
    const path = mood === "great" ? `M ${-m} ${r * 0.12} Q 0 ${r * 0.75} ${m} ${r * 0.12}`
      : mood === "okay" ? `M ${-m * 0.8} ${r * 0.38} L ${m * 0.8} ${r * 0.38}`
        : `M ${-m} ${r * 0.55} Q 0 ${r * 0.05} ${m} ${r * 0.55}`;
    page.drawSvgPath(path, { x: cx, y: cy, borderColor: C.ink, borderWidth: 1.3, borderLineCap: LineCapStyle.Round });
    const w = bold.widthOfTextAtSize(label, 6.5);
    text(page, label, cx - w / 2, cy - r - 8, 6.5, bold, color);
  }

  function card(page, x, y, name) {
    const top = y + H;
    // Header band (the card's border is drawn last, on top, and is also the cut line)
    const band = 34;
    page.drawRectangle({ x, y: top - band, width: W, height: band, color: C.navy });
    page.drawRectangle({ x, y: top - band - 2.5, width: W, height: 2.5, color: C.blue });
    // The logo has a white square behind it: a white circle big enough to hide the corners.
    page.drawCircle({ x: x + PAD + 12, y: top - band / 2, size: 14.5, color: C.white });
    const s = 20.5 / Math.max(logo.width, logo.height);
    page.drawImage(logo, { x: x + PAD + 12 - (logo.width * s) / 2, y: top - band / 2 - (logo.height * s) / 2, width: logo.width * s, height: logo.height * s });
    text(page, "CODE NINJAS", x + PAD + 31, top - 15.5, 11, bold, C.white);
    text(page, "JR SESSION CARD", x + PAD + 31, top - 26, 6.5, bold, C.sky);

    // Name and date: everything staff write on goes on the white part of the card.
    let cy = top - band - 18;
    const dateX = x + W - PAD - 82;
    text(page, "Ninja", x + PAD, cy, 8, bold, C.navy);
    writeLine(page, x + PAD + 26, dateX - 8, cy - 1.5);
    text(page, "Date", dateX, cy, 8, bold, C.navy);
    writeLine(page, dateX + 22, x + W - PAD, cy - 1.5);
    if (name) {
      const f = fit(bold, safe(bold, name), dateX - 8 - (x + PAD + 30), 11, 7);
      text(page, f.text, x + PAD + 30, cy + 0.5, f.size, bold, C.ink);
    }

    // How they felt: circle one
    cy -= 13;
    text(page, "Today I felt", x + PAD, cy - 12, 8, bold, C.navy);
    text(page, "(circle one)", x + PAD, cy - 21, 6, font, C.grey);
    const r = 10.5;
    const faceY = cy - 12;
    const first = x + PAD + 85 + r;
    const last = x + W - PAD - Math.max(r, bold.widthOfTextAtSize("Great!", 6.5) / 2);   // stays inside the card
    // Saddest on the left, happiest on the right: the order the Ninjas are used to.
    face(page, first, faceY, r, "tough", C.tough, "Tough day");
    face(page, (first + last) / 2, faceY, r, "okay", C.okay, "Okay");
    face(page, last, faceY, r, "great", C.great, "Great!");

    // What they did
    cy = faceY - r - 21;
    text(page, "What I did today", x + PAD, cy, 8, bold, C.navy);
    writeLine(page, x + PAD + 72, x + W - PAD, cy - 1.5);
    writeLine(page, x + PAD, x + W - PAD, cy - 14);

    // Skills
    const rows = Math.max(1, Math.ceil(skillList.length / 3));
    const boxTop = cy - 21;
    const boxH = 13 + rows * 9.5;
    if (skillList.length) {
      page.drawSvgPath(roundRect(W - 2 * PAD, boxH, 5), { x: x + PAD, y: boxTop, color: C.tint });
      text(page, "Skills we worked on today", x + PAD + 6, boxTop - 9, 6.8, bold, C.navy);
      const hint = "tick each one";
      text(page, hint, x + W - PAD - 6 - font.widthOfTextAtSize(hint, 5.5), boxTop - 9, 5.5, font, C.grey);
      const colW = (W - 2 * PAD - 12) / 3;
      skillList.forEach((label, i) => {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const sx = x + PAD + 6 + col * colW;
        const sy = boxTop - 19.5 - row * 9.5;
        page.drawRectangle({ x: sx, y: sy - 0.5, width: 6, height: 6, color: C.white, borderColor: C.navy, borderWidth: 0.6 });
        const f = fit(font, safe(font, label), colW - 10, 6.2, 4.8);
        text(page, f.text, sx + 8.5, sy + 0.5, f.size, font, C.ink);
      });
    }

    // Note for the parent
    cy = boxTop - (skillList.length ? boxH : 0) - 12;
    text(page, "Sensei's note for parents", x + PAD, cy, 8, bold, C.navy);
    writeLine(page, x + PAD + 110, x + W - PAD, cy - 1.5);
    const footY = y + 9;
    for (let ly = cy - 14; ly > footY + 12; ly -= 13) writeLine(page, x + PAD, x + W - PAD, ly);

    // Footer: who wrote it, and where parents see more
    text(page, "Sensei", x + PAD, footY, 6.5, bold, C.navy);
    writeLine(page, x + PAD + 25, x + PAD + 92, footY - 1);
    if (portal) {
      const words = "Checklist online: ";
      const room = W - 2 * PAD - 98;
      const f = fit(bold, safe(bold, portal), room - font.widthOfTextAtSize(words, 5.3), 5.3, 4.2);
      const fullW = font.widthOfTextAtSize(words, 5.3) + bold.widthOfTextAtSize(f.text, f.size);
      const rx = x + W - PAD - fullW;
      text(page, words, rx, footY, 5.3, font, C.grey);
      text(page, f.text, rx + font.widthOfTextAtSize(words, 5.3), footY, f.size, bold, C.blue);
    }
    page.drawRectangle({ x, y, width: W, height: H, borderColor: C.navy, borderWidth: 1 });
  }

  for (let i = 0; i < total; i += PER_PAGE) {
    const page = out.addPage(PAGE);
    for (let k = 0; k < PER_PAGE; k++) {
      const col = k % COLUMNS;
      const row = Math.floor(k / COLUMNS);
      // Each card is drawn at its base size at (0, 0), moved to its place and scaled to fill it.
      page.pushOperators(pushGraphicsState(),
        concatTransformationMatrix(SCALE, 0, 0, SCALE, MARGIN + col * cellW, PAGE[1] - MARGIN - (row + 1) * cellH));
      card(page, 0, 0, printed[i + k] || "");
      page.pushOperators(popGraphicsState());
    }
  }

  return {
    bytes: await out.save(),
    filename: (title || "JR Session Cards") + ".pdf",
    count: total, named: printed.length, pages: total / PER_PAGE,
  };
}
