// Emailing parents from the Ninjas page: who gets the email, filling in names, and the
// Outlook on the web "new message" links. No sending happens here - the link opens a
// ready-made draft in Outlook and staff press Send themselves.
//
// Rows are Active Ninjas class rows (name, ninja_uid, day, family_name, family_email).

// "center" opens the draft in the center's own mailbox (Outlook on the web's address for a shared
// mailbox someone has access to), so it is sent from oakvilleonca@codeninjas.com.
export const CENTER_MAILBOX = "oakvilleonca@codeninjas.com";
export const OUTLOOK_CHOICES = {
  center: { label: `Outlook on the web - send from ${CENTER_MAILBOX}`, base: `https://outlook.office.com/mail/${CENTER_MAILBOX}/deeplink/compose` },
  office: { label: "Outlook on the web - work / school (outlook.office.com)", base: "https://outlook.office.com/mail/deeplink/compose" },
  live: { label: "Outlook on the web - personal (outlook.live.com)", base: "https://outlook.live.com/mail/0/deeplink/compose" },
  mailto: { label: "This computer's email app", base: "mailto:" },
};
/** What "Open in" starts on until someone picks something else on that computer. */
export const DEFAULT_OUTLOOK = "center";

/** Blind-copied (Bcc) on every email to parents, so the center has a record of what went out. */
export const RECORD_BCC = "oakvilleonca@codeninjas.com";
/** A Bcc list with the center's record address added (once). */
export const withRecord = (emails) => {
  const list = [...(emails || [])];
  return list.some((e) => String(e).toLowerCase() === RECORD_BCC) ? list : [...list, RECORD_BCC];
};

/** Outlook keeps working with long links, but very long ones can be cut off; stay well under. */
export const MAX_LINK_LENGTH = 7500;
/** Most parents in one Bcc email (Outlook allows more; smaller batches are less likely to be flagged as spam). */
export const MAX_PER_EMAIL = 50;

export const TEMPLATES = [
  { id: "blank", label: "Blank", subject: "", body: "" },
  {
    id: "holiday",
    label: "Holiday closure - membership extended",
    subject: "Holiday closure - your membership is being extended",
    body:
      "Hi {parent},\n\n" +
      "We will be closed from [first day] to [last day] for the holidays, so {ninja} will miss their {day} class. " +
      "To make up for it, we are extending your membership by [how long] at no extra cost. There is nothing you need to do.\n\n" +
      "Thank you for being part of our dojo, and happy holidays!\n",
  },
  {
    id: "closed",
    label: "Class cancelled",
    subject: "{day} class cancelled",
    body:
      "Hi {parent},\n\n" +
      "Unfortunately we have to cancel {ninja}'s {day} class on [date] because [reason]. " +
      "Please reply to this email and we will help you book a make-up class.\n\n" +
      "Sorry for the inconvenience, and thank you for understanding.\n",
  },
  {
    id: "missed",
    label: "Missed class (record for the parent)",
    subject: "{ninja} missed class on [class date]",
    body:
      "Hi {parent},\n\n" +
      "We missed {ninja} at their {day} {time} class on [class date]. We are letting you know so you have a record that they were not in class.\n\n" +
      "If you would like to book a make-up class, just reply to this email and we will find a time that works.\n\n" +
      "See you next time!\n",
  },
  {
    id: "camp",
    label: "Camp: Tinkercad designs from home",
    subject: "See {ninja}'s 3D designs from home",
    body:
      "Hi {parent},\n\n" +
      "At our {camp} camp, {ninja} learned 3D modelling in Tinkercad. The designs can be opened and worked on from home too. " +
      "It is free and runs in a web browser; a computer with a mouse works best.\n\n" +
      "1. Go to https://www.tinkercad.com/joinclass\n" +
      "2. Enter the class code: {class code}\n" +
      "3. Choose to join with a nickname, and enter: {nickname}\n" +
      "4. Open any design and click Tinker this to edit it\n\n" +
      "Please keep these details private: anyone who has them can open the designs. The class will stay open until [last day].\n\n" +
      "To keep a copy, open a design, click Export and choose .STL. That file can be 3D printed, but it can't be edited as easily as the design in Tinkercad.\n\n" +
      "Questions? Just reply to this email.\n",
  },
  {
    id: "camp-files",
    label: "Camp: files and links (Padlet, Google Drive...)",
    subject: "{camp}: files from {ninja}'s camp",
    body:
      "Hi {parent},\n\n" +
      "Thank you for joining us for {camp} ({day}). We are sharing [what you are sharing] from {ninja}'s camp. You can open it here:\n\n" +
      "[link]\n\n" +
      "The link opens in a web browser. If it doesn't open or asks for permission, just reply to this email and we will help.\n\n" +
      "Please keep the link private, as other children's work may be there too.\n\n" +
      "We hope to see {ninja} again soon!\n",
  },
  {
    id: "general",
    label: "General note to parents",
    subject: "",
    body: "Hi {parent},\n\n\n\nThank you!\n",
  },
];

/** The setting admins save their own templates in: { templates: [{id, label, subject, body}], missed_text }. */
export const TEMPLATES_SETTING = "message_templates";
export const MISSED_ID = "missed";
/** The emails the Camps page starts on (js/lib/camps.js also fills in {camp}, {class code} and {nickname}). */
export const CAMP_ID = "camp";              // a camp that uses Tinkercad
export const CAMP_FILES_ID = "camp-files";  // any other camp
/** Uses something only the Camps page can fill in, so it is offered there and not on the Ninjas page. */
export const isCampTemplate = (t) => t.id === CAMP_ID || t.id === CAMP_FILES_ID || /\{\s*(camp|class code|nickname)\s*\}/i.test(`${t.subject}\n${t.body}`);
/** Needs a Tinkercad class code or nickname, so it is only offered for camps that use Tinkercad. */
export const isTinkercadTemplate = (t) => t.id === CAMP_ID || /\{\s*(class code|nickname)\s*\}/i.test(`${t.subject}\n${t.body}`);
const ALWAYS_KEPT = [MISSED_ID, CAMP_ID, CAMP_FILES_ID]; // used by a button, so they can be changed but not deleted
const MAX_TEMPLATES = 40;

function slug(text) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "template";
}

/**
 * Tidy a list of templates before saving: names required, ids kept (or made from the name) and
 * never repeated, "Blank" left out (it is always offered), and the missed-class and two camp ones always kept.
 */
export function cleanTemplates(list) {
  if (!Array.isArray(list)) throw new Error("templates must be a list");
  const out = [];
  const used = new Set(["blank"]);
  list.slice(0, MAX_TEMPLATES).forEach((t) => {
    const label = String((t && t.label) || "").trim().slice(0, 80);
    const subject = String((t && t.subject) || "").trim().slice(0, 200);
    const body = String((t && t.body) || "").replace(/\r\n/g, "\n").slice(0, 5000);
    if (!label && !subject && !body.trim()) return; // an empty new one: skip
    if (!label) throw new Error("Every template needs a name.");
    let id = String((t && t.id) || "").trim() || slug(label);
    if (id === "blank") id = slug(label);
    let n = 2;
    const base = id;
    while (used.has(id)) id = `${base}-${n++}`;
    used.add(id);
    out.push({ id, label, subject, body });
  });
  ALWAYS_KEPT.filter((id) => !out.some((t) => t.id === id)).forEach((id) => out.push({ ...TEMPLATES.find((t) => t.id === id) }));
  return out;
}

/** The templates to offer: Blank, then the saved ones (or the built-in ones until an admin saves some). */
export function templatesFrom(saved) {
  const own = saved && Array.isArray(saved.templates) && saved.templates.length ? saved.templates : TEMPLATES.filter((t) => t.id !== "blank");
  const list = [TEMPLATES[0], ...own.filter((t) => t && t.id !== "blank")];
  ALWAYS_KEPT.filter((id) => !list.some((t) => t.id === id)).forEach((id) => list.push(TEMPLATES.find((t) => t.id === id)));
  return list;
}

/** The missed-class text message: the saved one, or the built-in one. */
export function missedTextFrom(saved) {
  return (saved && String(saved.missed_text || "").trim()) ? String(saved.missed_text) : MISSED_TEXT;
}

/** The text message for a missed class (pasted into the CRM). Short, so it fits in one or two texts. */
export const MISSED_TEXT =
  "Hi {parent}, {ninja} was not at their {day} {time} class on [class date]. We're letting you know for your records. " +
  "Reply here if you'd like to book a make-up class.";

const WEEK = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/** Every email address in a parent's email box ("a@x.com; b@y.com" -> both), lowercased, no repeats. */
export function splitEmails(value) {
  const out = [];
  String(value || "").split(/[\s,;]+/).forEach((part) => {
    const e = part.trim().replace(/^<|>$/g, "").toLowerCase();
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && !out.includes(e)) out.push(e);
  });
  return out;
}

const firstWord = (s) => String(s || "").trim().split(/\s+/)[0] || "";
const nameKey = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

/** "Mia" / "Mia and Leo" / "Mia, Leo and Sam" */
export function joinNames(names) {
  const list = names.filter(Boolean);
  if (list.length <= 1) return list[0] || "";
  return list.slice(0, -1).join(", ") + " and " + list[list.length - 1];
}

// "4:30 PM - 5:30 PM" -> minutes since midnight, for putting class times in order.
function timeOrder(slot) {
  const m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(slot || "");
  if (!m) return 99999;
  let hour = parseInt(m[1], 10);
  const meridiem = (m[3] || (/(am|pm)/i.exec(slot) || [])[1] || "").toLowerCase();
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  return hour * 60 + (m[2] ? parseInt(m[2], 10) : 0);
}

function dayOrder(day) {
  const i = WEEK.indexOf(String(day || "").trim().toLowerCase());
  return i < 0 ? 99 : i;
}

/** Phone numbers in a parent's phone box, as typed, no repeats (by digits). */
export function splitPhones(value) {
  const out = [];
  String(value || "").split(/[,;\/]+|\s{2,}/).forEach((part) => {
    const p = part.trim();
    const digits = p.replace(/\D/g, "");
    if (digits.length >= 7 && !out.some((x) => x.replace(/\D/g, "") === digits)) out.push(p);
  });
  return out;
}

// One entry per Ninja (whatever number of classes), with their parent's details, days and times.
function ninjasOf(rows) {
  const ninjas = new Map();
  (rows || []).forEach((r) => {
    const key = r.ninja_uid || "name:" + nameKey(r.name);
    if (!key || key === "name:") return;
    let n = ninjas.get(key);
    if (!n) {
      n = { key, name: String(r.name || "").trim(), uid: r.ninja_uid || "", parentName: "", emails: [], phones: [], days: [], times: [] };
      ninjas.set(key, n);
    }
    if (!n.parentName && r.family_name) n.parentName = String(r.family_name).trim();
    splitEmails(r.family_email).forEach((e) => { if (!n.emails.includes(e)) n.emails.push(e); });
    splitPhones(r.family_phone).forEach((p) => { if (!n.phones.includes(p)) n.phones.push(p); });
    const day = String(r.day || "").trim();
    if (day && !n.days.includes(day)) n.days.push(day);
    const time = String(r.time_slot || "").trim();
    if (time && !n.times.includes(time)) n.times.push(time);
  });
  return [...ninjas.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Ninjas of the same family (same key) become one entry.
function groupFamilies(ninjas, keyOf) {
  const families = new Map();
  ninjas.forEach((n) => {
    const key = keyOf(n);
    let f = families.get(key);
    if (!f) {
      f = { key, emails: [], phones: [], parentName: "", ninjas: [], days: [], times: [] };
      families.set(key, f);
    }
    if (!f.parentName) f.parentName = n.parentName;
    f.ninjas.push({ name: n.name, uid: n.uid });
    ["emails", "phones", "days", "times"].forEach((k) => n[k].forEach((v) => { if (!f[k].includes(v)) f[k].push(v); }));
  });
  const list = [...families.values()];
  list.forEach((f) => {
    f.days.sort((a, b) => dayOrder(a) - dayOrder(b) || a.localeCompare(b));
    f.times.sort((a, b) => timeOrder(a) - timeOrder(b) || a.localeCompare(b));
  });
  list.sort((a, b) => (a.parentName || a.emails[0] || a.ninjas[0].name).localeCompare(b.parentName || b.emails[0] || b.ninjas[0].name));
  return list;
}

/**
 * Group class rows into one entry per family email (a parent with two Ninjas gets one email).
 * Returns { families: [{ key, emails, phones, parentName, ninjas: [{name, uid}], days, times }], missing: [{name, uid, parentName}] }.
 * `missing` = Ninjas with no usable parent email, so staff can fix them.
 */
export function emailRecipients(rows) {
  const ninjas = ninjasOf(rows);
  const missing = ninjas.filter((n) => !n.emails.length).map((n) => ({ name: n.name, uid: n.uid, parentName: n.parentName }));
  const families = groupFamilies(ninjas.filter((n) => n.emails.length), (n) => n.emails.slice().sort().join(";"));
  return { families, missing };
}

/**
 * Every family, whether they have an email, a phone number, both or neither (for texting about a
 * missed class). Same family = same email, else same phone number, else same parent name.
 */
export function familyRecipients(rows) {
  return groupFamilies(ninjasOf(rows), (n) => (n.emails.length ? "e:" + n.emails.slice().sort().join(";")
    : n.phones.length ? "p:" + n.phones.map((p) => p.replace(/\D/g, "")).sort().join(";")
    : n.parentName ? "f:" + nameKey(n.parentName) : "n:" + n.key));
}

/**
 * Fill in {parent}, {ninja}, {day} and {time}. With a family: that parent's first name, their Ninjas'
 * first names, their class days (or `day` when the email is for one day) and class times. Without one
 * (a single email to everyone): "Ninja families", "your Ninja", the day or "regular", and no time.
 */
export function fillTemplate(text, family, options) {
  const day = (options && options.day) || "";
  let parent, ninja, days, times;
  if (family) {
    parent = firstWord(family.parentName) || "there";
    ninja = joinNames(family.ninjas.map((n) => firstWord(n.name))) || "your Ninja";
    days = day || joinNames(family.days) || "regular";
    times = joinNames(family.times || []);
  } else {
    parent = "Ninja families";
    ninja = "your Ninja";
    days = day || "regular";
    times = "";
  }
  return String(text || "")
    .replace(/\{\s*parent\s*\}/gi, parent)
    .replace(/\{\s*ninja\s*\}/gi, ninja)
    .replace(/\{\s*day\s*\}/gi, days)
    .replace(/ ?\{\s*time\s*\}/gi, times ? " " + times : "");
}

/** The [square bracket] blanks in a message, in order, each once: "[first day]" -> "first day". */
export function findBlanks(...texts) {
  const out = [];
  texts.forEach((t) => {
    for (const m of String(t || "").matchAll(/\[([^\[\]\n]{1,40})\]/g)) {
      const label = m[1].trim();
      if (label && !out.some((x) => x.toLowerCase() === label.toLowerCase())) out.push(label);
    }
  });
  return out;
}

/** Put what staff typed into the blanks: { "first day": "Wednesday, December 24" }. Empty ones stay as [first day]. */
export function fillBlanks(text, values) {
  const lookup = {};
  Object.entries(values || {}).forEach(([k, v]) => { if (String(v || "").trim()) lookup[k.trim().toLowerCase()] = String(v).trim(); });
  return String(text || "").replace(/\[([^\[\]\n]{1,40})\]/g, (all, label) => lookup[label.trim().toLowerCase()] ?? all);
}

/** "2026-12-24" -> "Thursday, December 24" (for blanks filled from a date picker). */
export function niceDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return String(iso || "");
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
}

/** The link that opens a new message in Outlook (or the email app) with everything filled in. */
export function composeLink(choice, { to = [], cc = [], bcc = [], subject = "", body = "" }) {
  const outlook = OUTLOOK_CHOICES[choice] || OUTLOOK_CHOICES.office;
  const enc = encodeURIComponent;
  if (choice === "mailto") {
    const params = [];
    if (cc.length) params.push("cc=" + cc.map(enc).join(","));
    if (bcc.length) params.push("bcc=" + bcc.map(enc).join(","));
    if (subject) params.push("subject=" + enc(subject));
    if (body) params.push("body=" + enc(body.replace(/\r?\n/g, "\r\n")));
    return "mailto:" + to.map(enc).join(",") + (params.length ? "?" + params.join("&") : "");
  }
  const params = [];
  if (to.length) params.push("to=" + to.map(enc).join(";"));
  if (cc.length) params.push("cc=" + cc.map(enc).join(";"));
  // Outlook on the web does not reliably take a Bcc list from the link, so the window copies the
  // addresses for staff to paste into Bcc; it is still passed here for anyone who calls it with one.
  if (bcc.length) params.push("bcc=" + bcc.map(enc).join(";"));
  params.push("subject=" + enc(subject));
  params.push("body=" + enc(body));
  return outlook.base + "?" + params.join("&");
}

/**
 * One email to everyone, with every parent in Bcc so nobody sees the others' addresses.
 * Split into several emails when there are many parents, so each link stays short enough.
 * Returns [{ link, emails, subject, body }] (subject / body with the fill-ins done).
 */
export function groupEmailLinks(choice, families, { subject = "", body = "", day = "", blanks = {} } = {}) {
  const addresses = [];
  families.forEach((f) => f.emails.forEach((e) => { if (!addresses.includes(e)) addresses.push(e); }));
  const filled = { subject: fillTemplate(fillBlanks(subject, blanks), null, { day }), body: fillTemplate(fillBlanks(body, blanks), null, { day }) };
  const base = composeLink(choice, { bcc: [RECORD_BCC], ...filled }).length;
  const batches = [];
  let current = [];
  let length = base;
  addresses.forEach((e) => {
    const extra = encodeURIComponent(e).length + 5;
    if (current.length && (current.length >= MAX_PER_EMAIL || length + extra > MAX_LINK_LENGTH)) {
      batches.push(current);
      current = [];
      length = base;
    }
    current.push(e);
    length += extra;
  });
  if (current.length) batches.push(current);
  // emails = the parents in this email; bcc = them and the center's record address.
  return batches.map((emails) => ({ emails, bcc: withRecord(emails), ...filled, link: composeLink(choice, { bcc: withRecord(emails), ...filled }) }));
}

/** A text for one family, with their names and the blanks filled in. */
export function familyText(family, text, { day = "", blanks = {} } = {}) {
  return fillTemplate(fillBlanks(text, blanks), family, { day });
}

/** One personal email per family: { link, subject, body } with their names filled in. */
export function familyEmailLink(choice, family, { subject = "", body = "", day = "", blanks = {} } = {}) {
  const filled = { subject: fillTemplate(fillBlanks(subject, blanks), family, { day }), body: fillTemplate(fillBlanks(body, blanks), family, { day }) };
  return { ...filled, link: composeLink(choice, { to: family.emails, bcc: [RECORD_BCC], ...filled }) };
}
