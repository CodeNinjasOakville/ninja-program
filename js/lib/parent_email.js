// Emailing parents from the Ninjas page: who gets the email, filling in names, and the
// Outlook on the web "new message" links. No sending happens here - the link opens a
// ready-made draft in Outlook and staff press Send themselves.
//
// Rows are Active Ninjas class rows (name, ninja_uid, day, family_name, family_email).

export const OUTLOOK_CHOICES = {
  office: { label: "Outlook on the web - work / school (outlook.office.com)", base: "https://outlook.office.com/mail/deeplink/compose" },
  live: { label: "Outlook on the web - personal (outlook.live.com)", base: "https://outlook.live.com/mail/0/deeplink/compose" },
  mailto: { label: "This computer's email app", base: "mailto:" },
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
    id: "general",
    label: "General note to parents",
    subject: "",
    body: "Hi {parent},\n\n\n\nThank you!\n",
  },
];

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

function dayOrder(day) {
  const i = WEEK.indexOf(String(day || "").trim().toLowerCase());
  return i < 0 ? 99 : i;
}

/**
 * Group class rows into one entry per family email (a parent with two Ninjas gets one email).
 * Returns { families: [{ key, emails, parentName, ninjas: [{name, uid}], days }], missing: [{name, uid, parentName}] }.
 * `missing` = Ninjas with no usable parent email, so staff can fix them.
 */
export function emailRecipients(rows) {
  const ninjas = new Map(); // one entry per Ninja, whatever number of classes
  (rows || []).forEach((r) => {
    const key = r.ninja_uid || "name:" + nameKey(r.name);
    if (!key || key === "name:") return;
    let n = ninjas.get(key);
    if (!n) {
      n = { name: String(r.name || "").trim(), uid: r.ninja_uid || "", parentName: "", emails: [], days: [] };
      ninjas.set(key, n);
    }
    if (!n.parentName && r.family_name) n.parentName = String(r.family_name).trim();
    splitEmails(r.family_email).forEach((e) => { if (!n.emails.includes(e)) n.emails.push(e); });
    const day = String(r.day || "").trim();
    if (day && !n.days.includes(day)) n.days.push(day);
  });

  const families = new Map();
  const missing = [];
  [...ninjas.values()].sort((a, b) => a.name.localeCompare(b.name)).forEach((n) => {
    if (!n.emails.length) {
      missing.push({ name: n.name, uid: n.uid, parentName: n.parentName });
      return;
    }
    const key = n.emails.slice().sort().join(";");
    let f = families.get(key);
    if (!f) {
      f = { key, emails: n.emails.slice(), parentName: n.parentName, ninjas: [], days: [] };
      families.set(key, f);
    }
    if (!f.parentName) f.parentName = n.parentName;
    f.ninjas.push({ name: n.name, uid: n.uid });
    n.days.forEach((d) => { if (!f.days.includes(d)) f.days.push(d); });
  });
  const list = [...families.values()];
  list.forEach((f) => f.days.sort((a, b) => dayOrder(a) - dayOrder(b) || a.localeCompare(b)));
  list.sort((a, b) => (a.parentName || a.emails[0]).localeCompare(b.parentName || b.emails[0]));
  return { families: list, missing };
}

/**
 * Fill in {parent}, {ninja} and {day}. With a family: that parent's first name, their Ninjas'
 * first names, their class days (or `day` when the email is for one day). Without one (a single
 * email to everyone): "Ninja families", "your Ninja", and the day or "regular".
 */
export function fillTemplate(text, family, options) {
  const day = (options && options.day) || "";
  let parent, ninja, days;
  if (family) {
    parent = firstWord(family.parentName) || "there";
    ninja = joinNames(family.ninjas.map((n) => firstWord(n.name))) || "your Ninja";
    days = day || joinNames(family.days) || "regular";
  } else {
    parent = "Ninja families";
    ninja = "your Ninja";
    days = day || "regular";
  }
  return String(text || "")
    .replace(/\{\s*parent\s*\}/gi, parent)
    .replace(/\{\s*ninja\s*\}/gi, ninja)
    .replace(/\{\s*day\s*\}/gi, days);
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
export function composeLink(choice, { to = [], bcc = [], subject = "", body = "" }) {
  const outlook = OUTLOOK_CHOICES[choice] || OUTLOOK_CHOICES.office;
  const enc = encodeURIComponent;
  if (choice === "mailto") {
    const params = [];
    if (bcc.length) params.push("bcc=" + bcc.map(enc).join(","));
    if (subject) params.push("subject=" + enc(subject));
    if (body) params.push("body=" + enc(body.replace(/\r?\n/g, "\r\n")));
    return "mailto:" + to.map(enc).join(",") + (params.length ? "?" + params.join("&") : "");
  }
  const params = [];
  if (to.length) params.push("to=" + to.map(enc).join(";"));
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
  const base = composeLink(choice, { bcc: [], ...filled }).length;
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
  return batches.map((emails) => ({ emails, ...filled, link: composeLink(choice, { bcc: emails, ...filled }) }));
}

/** One personal email per family: { link, subject, body } with their names filled in. */
export function familyEmailLink(choice, family, { subject = "", body = "", day = "", blanks = {} } = {}) {
  const filled = { subject: fillTemplate(fillBlanks(subject, blanks), family, { day }), body: fillTemplate(fillBlanks(body, blanks), family, { day }) };
  return { ...filled, link: composeLink(choice, { to: family.emails, ...filled }) };
}
