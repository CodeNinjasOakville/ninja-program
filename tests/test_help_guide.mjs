// The user guide (help/guide.md) must keep up with the app:
//  - every page, tab, view and menu button in index.html is mentioned in the guide;
//  - the guide reads cleanly (chapters, topics, nothing empty) and its search finds things;
//  - help/Ninja-Program-Guide.pdf was rebuilt after the guide last changed (npm run guide:pdf).
// When this fails after you add or rename a button: describe it in help/guide.md, then run
// `npm run guide:pdf`.
import fs from "node:fs";
import path from "node:path";
import { check, finish, ROOT } from "./helpers.mjs";
import { parseGuide, searchGuide, topicText } from "../js/help/guide_doc.js";
import { buildGuidePdf } from "../js/help/guide_pdf.js";
import { GUIDE_PDF, subjectFor } from "../tools/build_guide_pdf.mjs";

const markdown = fs.readFileSync(path.join(ROOT, "help/guide.md"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const guide = parseGuide(markdown);

// ---- The guide's shape
check("the guide has a title", !!guide.title, guide.title);
check("the guide has chapters", guide.chapters.length >= 5, guide.chapters.map((c) => c.title));
const empty = guide.chapters.flatMap((c) => (c.topics.length ? c.topics : [{ title: c.title + " (no topics)", blocks: [] }]))
  .filter((t) => !t.blocks.length).map((t) => t.title);
check("every chapter and topic has text", !empty.length, empty);

// ---- Everything someone can click on a page is described somewhere in the guide.
const decode = (s) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&hellip;|…/g, "").replace(/&#\d+;|&[a-z]+;/g, " ")
  .replace(/\s+/g, " ").trim();
const guideWords = (" " + guide.chapters.flatMap((c) => c.topics.map((t) => topicText(c, t))).join(" ") + " ")
  .toLowerCase().replace(/…/g, "").replace(/\s+/g, " ");

function labels(re) {
  const out = [];
  for (const m of html.matchAll(re)) out.push(decode(m[1]));
  return out.filter(Boolean);
}
const clickable = [
  ...labels(/<button class="tab-btn[^"]*"[^>]*>([\s\S]*?)<\/button>/g),            // top bar pages
  ...labels(/<button class="subtab-btn[^"]*"[^>]*>([\s\S]*?)<\/button>/g),         // Belts & Rewards parts
  ...labels(/<button class="leads-tab-btn[^"]*"[^>]*>([\s\S]*?)<\/button>/g),      // Leads tabs
  ...labels(/<button class="toggle-btn[^"]*"[^>]*>([\s\S]*?)<\/button>/g),         // views (Schedule / List / JR …)
  ...labels(/<summary class="btn-secondary">([\s\S]*?)<\/summary>/g).map((s) => s.replace(/\s*&#9662;|▾/g, "").trim()), // More / Print menus
];
// Buttons inside the More / Print menus
for (const menu of html.matchAll(/<div class="menu-items">([\s\S]*?)<\/div>/g)) {
  for (const m of menu[1].matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)) clickable.push(decode(m[1]));
}
// The main buttons at the top of each page
for (const m of html.matchAll(/<button class="btn-(?:primary|secondary)"[^>]*id="(\w+)"[^>]*>([\s\S]*?)<\/button>/g)) {
  if (/(Cancel|Close|Refresh)$/.test(m[1]) || /^(Cancel|Close|Done|Later|Save|Refresh)$/.test(decode(m[2]))) continue;
  clickable.push(decode(m[2]));
}
const missing = [...new Set(clickable)].filter((label) => !guideWords.includes(label.toLowerCase().replace(/\s*&\s*/g, " & ")));
check("every page, tab, view and button in index.html is described in help/guide.md", !missing.length,
  "Not in the guide yet: " + missing.join(" | ") + "  -> add them to help/guide.md, then run npm run guide:pdf");
check("the button check really looked at the page", clickable.length > 40, clickable.length);

// ---- Search
const first = (q) => (searchGuide(guide, q)[0] || {}).topic?.title || "";
check("search finds giving rewards", /giving rewards/i.test(first("give rewards")), first("give rewards"));
check("search finds the MyStudio import", /mystudio/i.test(first("import mystudio")), first("import mystudio"));
check("search understands other words (kid = Ninja)", searchGuide(guide, "add a kid").length > 0);
check("search needs every word", searchGuide(guide, "certificate zzqx").length === 0);
check("an empty search matches nothing (the page then shows the whole guide)", searchGuide(guide, "  ").length === 0);

// ---- The PDF: the in-app download works, and the copy saved in the project matches the guide.
const bytes = await buildGuidePdf(markdown);
const pdf = await globalThis.PDFLib.PDFDocument.load(bytes);
check("the guide makes a PDF with several pages", pdf.getPageCount() > 5, pdf.getPageCount());
check("the PDF is the same every time for the same guide",
  Buffer.compare(Buffer.from(bytes), Buffer.from(await buildGuidePdf(markdown))) === 0);
let saved = null;
try { saved = await globalThis.PDFLib.PDFDocument.load(fs.readFileSync(GUIDE_PDF)); } catch (_) { /* reported below */ }
check("help/Ninja-Program-Guide.pdf exists", !!saved, "run: npm run guide:pdf");
check("help/Ninja-Program-Guide.pdf is up to date with help/guide.md", saved && saved.getSubject() === subjectFor(markdown),
  "the guide changed since the PDF was made - run: npm run guide:pdf");

finish("user guide");
