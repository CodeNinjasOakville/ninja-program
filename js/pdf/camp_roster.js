// Printable camp rosters: one camp session per page (more if it doesn't fit) with each child's age,
// parent, phone, Tinkercad nickname (when the camp uses Tinkercad) and comments, and a box to tick for each day of the camp.
// It has families' details on it, so it is for staff only (it says so at the bottom).

import { campDatesLabel } from "../lib/camps.js";

const PAGE = [792, 612]; // letter, landscape
const MARGIN = 36;
const BOTTOM = 48;
const DAY_W = 34;
const MAX_DAYS = 10;

/** The camp's days: [{ iso, label: "Mon", date: "12/28" }]. Weekends are left out unless the camp is only a weekend. */
export function campDays(start, end) {
  const from = Date.parse(`${start}T00:00:00Z`), to = Date.parse(`${end || start}T00:00:00Z`);
  if (isNaN(from) || isNaN(to)) return [];
  const all = [];
  for (let t = from; t <= to && all.length < 60; t += 86400000) {
    const d = new Date(t);
    all.push({ iso: d.toISOString().slice(0, 10), weekday: d.getUTCDay(), label: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()], date: `${d.getUTCMonth() + 1}/${d.getUTCDate()}` });
  }
  const weekdays = all.filter((d) => d.weekday >= 1 && d.weekday <= 5);
  return (weekdays.length ? weekdays : all).slice(0, MAX_DAYS).map(({ iso, label, date }) => ({ iso, label, date }));
}

/** groups: from groupCamps (js/lib/camps.js), each with tinkercad: false to leave out the class code and nicknames. Returns { bytes, filename, count (children), pages }. */
export async function generateCampRosterPdf(groups) {
  if (!groups.length) throw new Error("No camps to print.");
  const { PDFDocument, StandardFonts, rgb } = globalThis.PDFLib;
  const out = await PDFDocument.create();
  const font = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.11, 0.13, 0.2), muted = rgb(0.42, 0.45, 0.5), line = rgb(0.8, 0.82, 0.86);
  const safe = (text) => {
    let s = "";
    for (const ch of String(text == null ? "" : text).replace(/\s+/g, " ").trim()) { try { font.encodeText(ch); s += ch; } catch (_) { s += "?"; } }
    return s;
  };
  // Words onto lines no wider than `width`; a single word that is too long is cut.
  const wrap = (text, f, size, width) => {
    const lines = [];
    let now = "";
    for (let word of safe(text).split(" ").filter(Boolean)) {
      while (f.widthOfTextAtSize(word, size) > width) {
        let n = word.length - 1;
        while (n > 1 && f.widthOfTextAtSize(word.slice(0, n), size) > width) n--;
        if (now) { lines.push(now); now = ""; }
        lines.push(word.slice(0, n));
        word = word.slice(n);
      }
      const next = now ? `${now} ${word}` : word;
      if (now && f.widthOfTextAtSize(next, size) > width) { lines.push(now); now = word; } else now = next;
    }
    if (now) lines.push(now);
    return lines;
  };

  let count = 0;
  for (const g of groups) {
    const days = campDays(g.start_date, g.end_date);
    const right = PAGE[0] - MARGIN, daysX = right - days.length * DAY_W;
    const room = daysX - MARGIN - 22 - 30;   // for child, parent, phone and nickname
    const tinkercad = g.tinkercad !== false;
    const cols = tinkercad ? [["#", 22], ["CHILD", room * 0.32], ["AGE", 30], ["PARENT", room * 0.26], ["PHONE", room * 0.21], ["NICKNAME", room * 0.21]]
      : [["#", 22], ["CHILD", room * 0.4], ["AGE", 30], ["PARENT", room * 0.34], ["PHONE", room * 0.26]];
    const xs = cols.map((_, i) => MARGIN + cols.slice(0, i).reduce((sum, c) => sum + c[1], 0));
    let page, y;

    const newPage = (more) => {
      page = out.addPage(PAGE);
      y = PAGE[1] - MARGIN - 18;
      const title = wrap(g.camp + (more ? " (continued)" : ""), bold, 18, right - MARGIN - 190)[0] || "";
      page.drawText(title, { x: MARGIN, y, size: 18, font: bold, color: ink });
      page.drawText("Sensei: ______________________", { x: right - 175, y, size: 11, font, color: ink });
      y -= 18;
      const kids = `${g.kids.length} ${g.kids.length === 1 ? "child" : "children"}`;
      page.drawText(safe([campDatesLabel(g.start_date, g.end_date), g.time_slot, kids, tinkercad && g.class_code && `Tinkercad class code: ${g.class_code}`].filter(Boolean).join("   |   ")),
        { x: MARGIN, y, size: 11, font, color: muted });
      y -= 28;
      cols.forEach(([label], i) => page.drawText(label, { x: xs[i], y, size: 9, font: bold, color: muted }));
      days.forEach((d, i) => {
        const at = daysX + i * DAY_W + DAY_W / 2;
        page.drawText(d.label, { x: at - bold.widthOfTextAtSize(d.label, 9) / 2, y: y + 10, size: 9, font: bold, color: muted });
        page.drawText(d.date, { x: at - font.widthOfTextAtSize(d.date, 8) / 2, y, size: 8, font, color: muted });
      });
      y -= 7;
      page.drawLine({ start: { x: MARGIN, y }, end: { x: right, y }, thickness: 1, color: line });
      page.drawText("Has families' details on it: for staff only, and shred it after the camp.", { x: MARGIN, y: 26, size: 8.5, font, color: muted });
    };

    newPage(false);
    g.kids.forEach((k, n) => {
      count++;
      const cells = [String(n + 1), k.name, k.age, k.parent_name, k.phone, k.nickname].slice(0, cols.length)
        .map((v, i) => wrap(v, i === 1 ? bold : font, 10.5, cols[i][1] - 6));
      const notes = wrap(k.comments, font, 9, daysX - xs[1] - 10);
      const height = Math.max(...cells.map((c) => c.length), 1) * 13 + notes.length * 11 + 12;
      if (y - height < BOTTOM) newPage(true);
      const top = y - 16;
      cells.forEach((lines, i) => lines.forEach((t, l) => page.drawText(t, { x: xs[i], y: top - l * 13, size: 10.5, font: i === 1 ? bold : font, color: i ? ink : muted })));
      const notesTop = top - Math.max(...cells.map((c) => c.length), 1) * 13 + 1;
      notes.forEach((t, l) => page.drawText(t, { x: xs[1], y: notesTop - l * 11, size: 9, font, color: ink }));
      days.forEach((_, i) => page.drawRectangle({ x: daysX + i * DAY_W + DAY_W / 2 - 6.5, y: top - 3, width: 13, height: 13, borderColor: ink, borderWidth: 0.9 }));
      y -= height;
      page.drawLine({ start: { x: MARGIN, y }, end: { x: right, y }, thickness: 0.5, color: line });
    });
  }
  const one = groups.length === 1 ? groups[0] : null;
  const filename = (one ? `Roster - ${one.camp} ${one.start_date}` : "Camp rosters").replace(/[^\w.\- ()]+/g, "_").trim() + ".pdf";
  return { bytes: await out.save(), filename, count, pages: out.getPageCount() };
}
