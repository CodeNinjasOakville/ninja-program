// The user guide (help/guide.md) read into chapters and topics, plus the search used by the Help page.
// The same parsed guide feeds the Help page (js/help/help_page.js), the PDF (js/help/guide_pdf.js)
// and the tests (tests/test_help_guide.mjs), so all three always agree.
//
// The guide is written in a small, plain Markdown:
//   # Title                (once, at the top)        ## Chapter          ### Topic
//   blank-line separated paragraphs                  - bullet            1. numbered step
//   "   - sub-bullet" under a numbered step          > Tip: a call-out
//   **bold** and `code` inside any line

/** "Leads page overview" -> "leads-page-overview" (used for links inside the Help page). */
export function slug(text) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "section";
}

/** "Press **Save** or `Esc`" -> [{text:"Press "}, {text:"Save", bold:true}, {text:" or "}, {text:"Esc", code:true}] */
export function parseInline(text) {
  const runs = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index) });
    runs.push(m[1] !== undefined ? { text: m[1], bold: true } : { text: m[2], code: true });
    last = re.lastIndex;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs;
}

export const plainText = (runs) => runs.map((r) => r.text).join("");

/**
 * Markdown -> { title, intro: [blocks], chapters: [{ title, id, topics: [{ title, id, blocks }] }] }
 * Blocks: { type: "p", runs } | { type: "tip", runs } | { type: "ul" | "ol", items: [{ runs, sub: [runs] }] }
 */
export function parseGuide(markdown) {
  const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
  const guide = { title: "", intro: [], chapters: [] };
  let blocks = guide.intro;
  let para = null;   // lines of the paragraph being read
  let list = null;   // the list being read
  const ids = new Set();
  const uniqueId = (text) => {
    let id = "help-" + slug(text);
    for (let n = 2; ids.has(id); n++) id = `help-${slug(text)}-${n}`;
    ids.add(id);
    return id;
  };
  const endPara = () => {
    if (para) blocks.push({ type: para.tip ? "tip" : "p", runs: parseInline(para.lines.join(" ")) });
    para = null;
  };
  const endAll = () => { endPara(); list = null; };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    let m;
    if (!line.trim()) { endAll(); continue; }
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) {
      endAll();
      const level = m[1].length;
      const text = m[2].trim();
      if (level === 1) guide.title = text;
      else if (level === 2) {
        const chapter = { title: text, id: uniqueId(text), topics: [] };
        guide.chapters.push(chapter);
        blocks = [];   // text straight under a chapter heading (none expected) goes nowhere visible
      } else {
        const chapter = guide.chapters[guide.chapters.length - 1];
        if (!chapter) throw new Error(`Topic "${text}" comes before any chapter (## heading).`);
        const topic = { title: text, id: uniqueId(text), blocks: [] };
        chapter.topics.push(topic);
        blocks = topic.blocks;
      }
      continue;
    }
    if ((m = /^\s{2,}[-*]\s+(.*)$/.exec(line)) && list && list.items.length) {
      endPara();
      list.items[list.items.length - 1].sub.push(parseInline(m[1]));
      continue;
    }
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const step = /^\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || step) {
      endPara();
      const type = bullet ? "ul" : "ol";
      if (!list || list.type !== type) { list = { type, items: [] }; blocks.push(list); }
      list.items.push({ runs: parseInline((bullet || step)[1]), sub: [] });
      continue;
    }
    if ((m = /^>\s?(.*)$/.exec(line))) {
      if (!para || !para.tip) { endAll(); para = { tip: true, lines: [] }; }
      para.lines.push(m[1]);
      continue;
    }
    // A line that carries on the last list item (no blank line in between).
    if (list && !para && /^\s+/.test(raw)) {
      const item = list.items[list.items.length - 1];
      item.runs = item.runs.concat(parseInline(" " + line.trim()));
      continue;
    }
    list = null;
    if (!para || para.tip) { endPara(); para = { tip: false, lines: [] }; }
    para.lines.push(line.trim());
  }
  endAll();
  return guide;
}

/** All the words of one topic, for searching. */
export function topicText(chapter, topic) {
  const parts = [chapter.title, topic.title];
  topic.blocks.forEach((b) => {
    if (b.runs) parts.push(plainText(b.runs));
    (b.items || []).forEach((item) => {
      parts.push(plainText(item.runs));
      item.sub.forEach((s) => parts.push(plainText(s)));
    });
  });
  return parts.join(" ");
}

// Words people may type for something the guide calls by another name. Searching any word in a
// group also finds the others.
const SYNONYMS = [
  ["ninja", "ninjas", "student", "students", "kid", "kids", "child", "children"],
  ["delete", "remove", "erase", "clear"],
  ["parent", "parents", "family", "families", "guardian", "customer"],
  ["belt", "belts", "rank", "ranks"],
  ["belt-up", "belt-ups", "beltup", "promotion", "promote", "level"],
  ["reward", "rewards", "bucks", "prize", "prizes"],
  ["print", "prints", "printing", "printed", "3d"],
  ["certificate", "certificates", "cert", "certs"],
  ["tag", "tags", "totem"],
  ["lead", "leads", "inquiry", "inquiries", "enquiry", "prospect"],
  ["gbs", "tour", "tours", "trial"],
  ["message", "messages", "text", "texts", "texting", "sms", "crm"],
  ["password", "login", "log", "sign", "signin"],
  ["import", "importing", "upload", "csv", "mystudio"],
  ["schedule", "class", "classes", "session", "sessions", "timetable"],
  ["settings", "options", "dropdown", "drop-down", "lists"],
  ["sync", "synced", "syncing", "saved", "save", "offline"],
  ["edit", "change", "rename", "fix"],
  ["pdf", "download", "printable"],
  ["drive", "folder", "folders", "google"],
  ["camp", "camps", "camper", "campers", "tinkercad"],
  ["jr", "junior", "scratchjr"],
  ["email", "emails", "emailing", "mail", "outlook", "newsletter", "bcc"],
  ["template", "templates", "ready-made", "wording"],
  ["missed", "absent", "absence", "attendance", "no-show", "skipped"],
  ["holiday", "holidays", "christmas", "closure", "closed", "extend", "extension"],
  ["admin", "admins", "administrator", "manager", "owner", "permission", "permissions", "role", "roles", "regular", "staff"],
  ["lock", "locked", "unlock", "disable", "disabled", "block", "ban"],
  ["activity", "audit", "history", "who"],
  ["restore", "restoring", "undo", "undelete", "recover"],
];
const SYNONYM_OF = new Map();
SYNONYMS.forEach((group) => group.forEach((word) => SYNONYM_OF.set(word, group)));

const normalize = (text) => String(text || "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9-]+/g, " ");

/** What was typed -> [[word, synonym, ...], ...] one group per typed word (short noise words dropped). */
export function searchTerms(query) {
  // "drop in" / "dropin" is one thing (Drop-in classes), not "drop" + the noise word "in".
  const words = normalize(String(query || "").replace(/\bdrop[\s-]?(ins?)\b/gi, "drop-$1"))
    .split(/\s+/).filter((w) => w && !STOP_WORDS.has(w));
  return [...new Set(words)].map((w) => {
    const group = SYNONYM_OF.get(w) || SYNONYM_OF.get(w.replace(/s$/, ""));
    return group ? [w, ...group.filter((g) => g !== w)] : [w];
  });
}
const STOP_WORDS = new Set(["a", "an", "the", "to", "do", "i", "how", "can", "my", "of", "on", "in", "for", "is", "it", "what", "where", "and", "or", "with", "we", "you"]);

/** "giving" / "given" / "gives" -> "giv": so any form of a word finds the others. */
export function stem(word) {
  let w = String(word || "").toLowerCase();
  for (const end of ["ing", "ies", "ed", "en", "es", "s"]) {
    if (w.length - end.length >= 3 && w.endsWith(end)) { w = w.slice(0, -end.length) + (end === "ies" ? "y" : ""); break; }
  }
  return w.length > 3 && w.endsWith("e") ? w.slice(0, -1) : w;
}
const stems = (text) => new Set(normalize(text).split(/\s+/).filter(Boolean).map(stem));

/**
 * Topics that contain every typed word (or one of its synonyms), best first:
 * [{ chapter, topic, score }]. An empty query matches nothing (the page then shows the whole guide).
 */
export function searchGuide(guide, query) {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const hits = [];
  guide.chapters.forEach((chapter) => chapter.topics.forEach((topic) => {
    const title = stems(chapter.title + " " + topic.title);
    const bodyText = normalize(topicText(chapter, topic));
    const body = stems(bodyText);
    let score = 0;
    for (const group of terms) {
      let best = 0;
      for (const w of group) {
        const exact = w === group[0] ? 1 : 0.6;   // the word typed counts more than a synonym
        const s = stem(w);
        if (title.has(s)) best = Math.max(best, 10 * exact);
        else if (body.has(s)) best = Math.max(best, 3 * exact);
        else if (w.length >= 4 && bodyText.includes(w)) best = Math.max(best, 1 * exact);
      }
      if (!best) return;   // this topic lacks one of the words
      score += best;
    }
    hits.push({ chapter, topic, score });
  }));
  return hits.sort((a, b) => b.score - a.score);
}
