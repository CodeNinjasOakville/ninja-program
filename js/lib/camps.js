// Camps: reading the camp schedule file, comparing it with the camps already here, and the email
// that gives each family their child's Tinkercad class code and nickname.
//
// The file is the center's "Winter Camps" workbook (.xlsx, or one of its sheets saved as .csv).
// Each roster sheet is one week + one session:
//   Date of Camp: | 21-December to 24-December       Time: | 9:00am to 12pm
//   # | Name of Camp | Ninja Name | Parents Name | Age | Email Address | Phone Number | Comments
// The header wording differs from sheet to sheet ("Child Name", "Name of Ninja", "Telephone Number"),
// so columns are found by the words in them. Sheets without a camp and a child column (the sensei
// schedule, totals) are skipped.

import { formatStartTime, slotStartMinutes, tidyName } from "./schedule_import.js";
import { nameKey } from "./belt_match.js";
import { familyRecipients, fillBlanks, fillTemplate, findBlanks, joinNames } from "./parent_email.js";

const text = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
const digits = (v) => String(v || "").replace(/\D/g, "");

/** The details that come from the file, in the order the review window lists changes. */
export const FILE_FIELDS = ["name", "camp", "parent_name", "age", "email", "phone", "comments"];
export const FIELD_LABELS = { name: "name", camp: "camp", parent_name: "parent", age: "age", email: "email", phone: "phone", comments: "comments" };

// ---------------------------------------------------------------- dates and times

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const isoOf = (y, m, d) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : "";
};

/**
 * "21-December to 24-December", "28-31 December 2026", "Dec 28 - Jan 1" or an Excel day number ->
 * { start: "2026-12-21", end: "2026-12-24" }; null when there is no date in it. With no year typed,
 * `year` is used, else the year that puts the camp closest to today.
 */
export function parseCampDates(value, { year = 0, today = new Date() } = {}) {
  const t = text(value).toLowerCase();
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const start = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * 86400000).toISOString().slice(0, 10);
    return { start, end: start };
  }
  const iso = [...t.matchAll(/\b(20\d\d)-(\d{1,2})-(\d{1,2})\b/g)].map((m) => isoOf(+m[1], +m[2], +m[3])).filter(Boolean);
  if (iso.length) return { start: iso[0], end: iso[1] || iso[0] };

  const years = [...t.matchAll(/\b(20\d\d)\b/g)].map((m) => +m[1]);
  const months = [...t.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/g)].map((m) => MONTHS.indexOf(m[1]) + 1);
  const days = [...t.replace(/\b20\d\d\b/g, " ").matchAll(/(?:^|\D)(\d{1,2})(?!\d)/g)].map((m) => +m[1]).filter((d) => d >= 1 && d <= 31);
  if (!months.length || !days.length) return null;
  const m1 = months[0], m2 = months[1] || m1, d1 = days[0], d2 = days[1] || d1;
  let y1 = years[0] || year;
  if (!y1) {
    const now = today.getFullYear();
    y1 = [now - 1, now, now + 1].sort((a, b) => Math.abs(Date.UTC(a, m1 - 1, d1) - today) - Math.abs(Date.UTC(b, m1 - 1, d1) - today))[0];
  } else if (years.length === 1 && m2 < m1 && t.lastIndexOf(String(years[0])) > t.search(/\d/) + 6) {
    y1 -= 1; // "28 December to 1 January 2027": the year belongs to the end
  }
  const start = isoOf(y1, m1, d1);
  const end = isoOf(m2 < m1 ? y1 + 1 : y1, m2, d2);
  return start ? { start, end: end && end >= start ? end : start } : null;
}

/** "9:00am to 12pm" -> "9:00 AM - 12:00 PM"; text with no time in it is kept as typed. */
export function tidyTime(value) {
  const t = text(value);
  const times = [...t.matchAll(/\d{1,2}(?::\d{2})?\s*(?:am|pm)/gi)].map((m) => formatStartTime(slotStartMinutes(m[0])));
  return times.length ? times.slice(0, 2).join(" - ") : t;
}

/** "Dec 21 - 24, 2026" / "Dec 28, 2026 - Jan 1, 2027" */
export function campDatesLabel(start, end) {
  if (!start) return "No date";
  const parts = (iso) => { const [y, m, d] = iso.split("-").map(Number); return { y, d, m: MONTHS[m - 1][0].toUpperCase() + MONTHS[m - 1].slice(1) }; };
  const a = parts(start), b = parts(end || start);
  if (start === (end || start)) return `${a.m} ${a.d}, ${a.y}`;
  if (a.y !== b.y) return `${a.m} ${a.d}, ${a.y} - ${b.m} ${b.d}, ${b.y}`;
  return `${a.m} ${a.d} - ${a.m === b.m ? "" : b.m + " "}${b.d}, ${b.y}`;
}

// ---------------------------------------------------------------- reading the file

const HEADERS = [
  ["name", /^(ninja|child|children|student|camper|participant|kid)s?('?s)?( full)? name$|^name of (the )?(ninja|child|student|camper|participant|kid)$|^(ninja|child|student|camper|participant)$/],
  ["camp", /^name of (the )?camp$|^camps?( name)?$/],
  ["parent_name", /parent|guardian|customer/],
  ["email", /e-?mail/],
  ["phone", /phone|^cell|^mobile/],
  ["age", /^age\b/],
  ["comments", /^(comment|note)s?$/],
];

function headerColumns(row) {
  const columns = {};
  row.forEach((c, i) => {
    const h = text(c).toLowerCase().replace(/[:*]/g, "").trim();
    if (!h) return;
    const found = HEADERS.find(([field, re]) => !(field in columns) && re.test(h));
    if (found) columns[found[0]] = i;
  });
  return "name" in columns && "camp" in columns ? columns : null;
}

// The value beside a label above the table: "Time:" | "9:00am to 12pm"
function besideLabel(rows, re) {
  for (const row of rows) {
    const at = row.findIndex((c) => re.test(text(c)));
    if (at < 0) continue;
    const own = text(row[at]).replace(re, "").trim();       // "Time: 9am to 12pm" in one cell
    const value = own || row.slice(at + 1).map(text).find(Boolean) || "";
    if (value && !/:$/.test(value)) return value;
  }
  return "";
}

// A date MyStudio's export left in the Comments column is not a comment.
const isDateText = (v) => /^\d{1,2}\/\d{1,2}\/\d{4}(\s+\d{1,2}:\d{2}\s*(am|pm)?)?$|^\d{4}-\d{2}-\d{2}$|^\d{5}(\.\d+)?$/i.test(v);

/**
 * A parent's name as "First Last". The file has "Lee, Kim" as well as "Kim Lee". A comma means the
 * last name came first, unless what follows it is the child's own last name ("Moe, Hammond" for Al Hammond).
 */
export function parentName(value, childName = "") {
  const parts = text(value).split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) return tidyName(parts.join(" "));
  const childLast = nameKey(childName).split(" ").slice(1).join(" ");
  const firstLast = childLast && nameKey(parts[1]) === childLast && nameKey(parts[0]) !== childLast;
  return (firstLast ? parts : parts.reverse()).map(tidyName).join(" ");
}

/**
 * sheets: [{ name, rows }] -> { signups: [{ start_date, end_date, time_slot, + FILE_FIELDS }], sheets: [names used], warnings }
 */
export function parseCampSheets(sheets, { today = new Date() } = {}) {
  const signups = [], used = [], warnings = [];
  for (const sheet of sheets) {
    const headerAt = sheet.rows.findIndex((row) => headerColumns(row));
    if (headerAt < 0) continue;
    const columns = headerColumns(sheet.rows[headerAt]);
    const above = sheet.rows.slice(0, headerAt), below = sheet.rows.slice(headerAt + 1);
    const at = (row, field) => (field in columns ? text(row[columns[field]]) : "");

    // No year typed beside "Date of Camp"? The sign-up dates pasted from MyStudio have one.
    const typed = besideLabel(above, /^dates?( of( the)? camps?)?\s*:?/i);
    const month = parseCampDates(typed || sheet.name, { today });
    const years = month ? below.flat().map((c) => /^(\d{1,2})\/\d{1,2}\/(20\d\d)\b/.exec(text(c))).filter((m) => m && +m[1] === +month.start.slice(5, 7)).map((m) => +m[2]) : [];
    const dates = parseCampDates(typed, { today, year: years[0] || 0 }) || parseCampDates(sheet.name, { today, year: years[0] || 0 });
    const time = tidyTime(besideLabel(above, /^times?\s*:?/i)) || (/\b(am|pm)\b/i.exec(sheet.name) || [""])[0].toUpperCase();

    let count = 0;
    for (const row of below) {
      const name = tidyName(at(row, "name"));
      const camp = at(row, "camp");
      if (!name || !camp) {
        if (/[a-z]/i.test(name + camp)) warnings.push(`${sheet.name}: a row has ${name ? `"${name}" but no camp` : `"${camp}" but no child`}, so it was skipped.`);
        continue;
      }
      const comments = at(row, "comments");
      const signup = {
        start_date: dates ? dates.start : "", end_date: dates ? dates.end : "", time_slot: time,
        name, camp, parent_name: parentName(at(row, "parent_name"), name), age: at(row, "age").replace(/\.0+$/, ""),
        email: at(row, "email").toLowerCase(), phone: at(row, "phone"), comments: isDateText(comments) ? "" : comments,
      };
      const twin = signups.find((s) => sessionKey(s) === sessionKey(signup) && sameChild(s, signup));
      if (twin) {
        warnings.push(`${name} is in the same session twice (${sheet.name})${twin.camp === camp ? "" : `: ${twin.camp} and ${camp}`}. The first one was used.`);
        continue;
      }
      signups.push(signup);
      count++;
    }
    if (count) used.push(sheet.name);
    if (count && !dates) warnings.push(`${sheet.name}: no camp dates were found beside "Date of Camp".`);
  }
  // One child spelled two ways ("Sam Lee" / "Samm Lee"): worth fixing in the file.
  const seen = new Set();
  signups.forEach((a, i) => signups.slice(i + 1).forEach((b) => {
    const pair = [a.name, b.name].sort().join(" / ");
    if (sameContact(a, b) && nameKey(a.name) !== nameKey(b.name) && similarNames(a.name, b.name) && !seen.has(pair)) {
      seen.add(pair);
      warnings.push(`${pair}: same parent and almost the same name. If this is one child, fix the spelling in the file.`);
    }
  }));
  return { signups, sheets: used, warnings };
}

// ---------------------------------------------------------------- comparing with what is here

/** One week + one session ("2026-12-28|540"). */
export const sessionKey = (s) => `${s.start_date || ""}|${slotStartMinutes(s.time_slot) ?? text(s.time_slot).toLowerCase()}`;
/** One camp in one session: the group that shares a Tinkercad class. */
export const campKey = (s) => `${sessionKey(s)}|${nameKey(s.camp)}`;

const sameContact = (a, b) => (!!a.email && nameKey(a.email) === nameKey(b.email)) || (digits(a.phone).length >= 10 && digits(a.phone).slice(-10) === digits(b.phone).slice(-10));
const hasContact = (s) => !!s.email || digits(s.phone).length >= 10;
// Same name, and not clearly two different families.
const sameChild = (a, b) => nameKey(a.name) === nameKey(b.name) &&
  (sameContact(a, b) || !hasContact(a) || !hasContact(b) || (!!a.parent_name && nameKey(a.parent_name) === nameKey(b.parent_name)));

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
/** The same name with a letter or two different, not a brother or sister. */
export function similarNames(a, b) {
  const [x, y] = [nameKey(a), nameKey(b)];
  return x[0] === y[0] && x.split(" ")[0].length > 3 && y.split(" ")[0].length > 3 && distance(x, y) <= 2;
}

/**
 * What the file would change: { add: [signup], update: [{ uid, name, camp, changes: [{field, from, to}] }],
 * missing: [row], same: count }. Blank cells never wipe something already here, and `missing` only
 * looks at sessions the file covers.
 */
export function compareCamps(signups, rows) {
  const add = [], update = [], left = new Set(rows);
  let same = 0;
  const inSession = (s) => [...left].filter((r) => sessionKey(r) === sessionKey(s));
  const matched = new Map();
  const take = (s, r) => { if (r) { matched.set(s, r); left.delete(r); } };
  signups.forEach((s) => take(s, inSession(s).find((r) => sameChild(r, s))));
  signups.filter((s) => !matched.has(s)).forEach((s) => take(s, inSession(s).find((r) => sameContact(r, s) && similarNames(r.name, s.name))));
  // A new email, phone and parent spelling at once: still the only child of that name in the session.
  signups.filter((s) => !matched.has(s)).forEach((s) => {
    const named = inSession(s).filter((r) => nameKey(r.name) === nameKey(s.name));
    if (named.length === 1 && signups.filter((x) => sessionKey(x) === sessionKey(s) && nameKey(x.name) === nameKey(s.name)).length === 1) take(s, named[0]);
  });
  for (const s of signups) {
    const r = matched.get(s);
    if (!r) { add.push(s); continue; }
    const changes = FILE_FIELDS.filter((f) => s[f] && (f === "phone" ? digits(s[f]) !== digits(r[f]) : text(s[f]) !== text(r[f])))
      .map((field) => ({ field, from: r[field] || "", to: s[field] }));
    if (changes.length) update.push({ uid: r.uid, name: r.name, camp: r.camp, start_date: r.start_date, end_date: r.end_date, time_slot: r.time_slot, changes });
    else same++;
  }
  const covered = new Set(signups.map(sessionKey));
  return { add, update, missing: rows.filter((r) => left.has(r) && covered.has(sessionKey(r))), same };
}

/** A key for a new row, made from the session and the child: importing one file on two computers makes one row. */
export function campUid(s, taken) {
  const base = `c-${s.start_date || "nodate"}-${slotStartMinutes(s.time_slot) ?? "x"}-${nameKey(s.name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "child"}`;
  let uid = base;
  for (let n = 2; taken(uid); n++) uid = `${base}-${n}`;
  return uid;
}

// ---------------------------------------------------------------- the screen and the emails

/** Rows -> one entry per camp, by date, then time, then name: { key, camp, start_date, end_date, time_slot, class_code, kids }. */
export function groupCamps(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = campKey(r);
    if (!groups.has(key)) groups.set(key, { key, camp: r.camp, start_date: r.start_date || "", end_date: r.end_date || "", time_slot: r.time_slot || "", class_code: "", kids: [] });
    const g = groups.get(key);
    if (!g.class_code) g.class_code = r.class_code || "";
    g.kids.push(r);
  }
  const list = [...groups.values()];
  list.forEach((g) => g.kids.sort((a, b) => a.name.localeCompare(b.name)));
  return list.sort((a, b) => a.start_date.localeCompare(b.start_date) ||
    (slotStartMinutes(a.time_slot) ?? 9999) - (slotStartMinutes(b.time_slot) ?? 9999) || a.camp.localeCompare(b.camp));
}

/** The setting that says which camps use Tinkercad: { "3d printing": true, "robotics": false }, by camp name. */
export const TINKERCAD_SETTING = "camp_tinkercad";
export const campNameKey = (camp) => nameKey(camp);

/**
 * Does this camp use Tinkercad (class code, nicknames, the Tinkercad email)? What an admin picked wins.
 * Until then: yes when a code or nickname was already typed in for it, or its name says 3D printing / design.
 */
export function usesTinkercad(camp, saved, rows = []) {
  const picked = saved && saved[campNameKey(camp)];
  if (typeof picked === "boolean") return picked;
  return rows.some((r) => campNameKey(r.camp) === campNameKey(camp) && (r.class_code || r.nickname)) ||
    /tinkercad|\b3-?d\b.*(print|design|model)|(print|design|model).*\b3-?d\b/i.test(camp);
}

/** One entry per family in a camp: { key, emails, phones, parentName, ninjas, kids }. */
export function campFamilies(group) {
  const byUid = new Map(group.kids.map((k) => [k.uid, k]));
  return familyRecipients(group.kids.map((k) => ({ ninja_uid: k.uid, name: k.name, family_name: k.parent_name, family_email: k.email, family_phone: k.phone })))
    .map((f) => ({ ...f, kids: f.ninjas.map((n) => byUid.get(n.uid)) }));
}

const uses = (message, field) => new RegExp(`\\{\\s*${field}\\s*\\}`, "i").test(message);

/**
 * The email for one family in a camp, everything filled in: { subject, body, missing }.
 * missing = what still has to be typed before it can go out (class code, a nickname, a [blank]).
 */
export function campEmail(group, family, { subject = "", body = "", blanks = {} } = {}) {
  const first = (name) => text(name).split(" ")[0];
  const kids = family.kids;
  const nickname = kids.length === 1 ? kids[0].nickname || "" : joinNames(kids.map((k) => `${k.nickname || "?"} (for ${first(k.name)})`));
  const both = `${subject}\n${body}`;
  const missing = [];
  if (uses(both, "class code") && !group.class_code) missing.push("the class code");
  if (uses(both, "nickname")) kids.filter((k) => !k.nickname).forEach((k) => missing.push(`${first(k.name)}'s nickname`));
  findBlanks(fillBlanks(both, blanks)).forEach((b) => missing.push(b));
  const values = { camp: group.camp, "class code": group.class_code, nickname, time: group.time_slot };
  const fill = (t) => {
    // Every {field} in one pass, after the blanks, so nothing typed in is filled in a second time.
    const day = campDatesLabel(group.start_date, group.end_date);
    return fillBlanks(t, blanks).replace(/\{\s*(camp|class code|nickname|time|parent|ninja|day)\s*\}/gi, (all, field) => {
      const f = field.toLowerCase();
      return f in values ? values[f] : f === "day" ? day : fillTemplate(all, family);
    });
  };
  return { subject: fill(subject), body: fill(body), missing };
}
