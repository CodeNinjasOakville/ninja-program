// JR Ninjas (anyone with a JR class) and the notes senseis keep on what each one is working on.
// Notes are matched to a Ninja by name, ignoring case and spacing, like belts are.

import { conn, getSetting } from "../core/db.js";
import { requireAdmin } from "../core/role.js";
import { route } from "./router.js";
import { ApiError, pyStr, todayISO } from "../lib/util.js";
import { nameKey } from "../lib/belt_match.js";
import { DEFAULT_JR_SKILLS, STATUSES, buildChecklist, parseSkills, summarize } from "../lib/jr_skills.js";
import { attendanceDays } from "../lib/rewards_by_day.js";
import { slotStartMinutes } from "../lib/schedule_import.js";
import { MAX_PAGES, MAX_SKILLS, cardSkills, generateSessionCardsPdf } from "../pdf/session_cards.js";

/** The skills from Settings (the starter list if Settings has none). */
export function jrSkillList() {
  const lines = getSetting("jr_skills", null);
  return parseSkills(Array.isArray(lines) && lines.length ? lines : DEFAULT_JR_SKILLS);
}

/** One Ninja's checklist + summary. notes: their JR notes, newest first. */
export function jrChecklist(ninja, notes, skills = jrSkillList()) {
  const key = nameKey(ninja.name);
  const set = conn.all("SELECT * FROM jr_skills ORDER BY id")
    .filter((r) => (ninja.uid && r.ninja_uid === ninja.uid) || (!r.ninja_uid && nameKey(r.name) === key));
  const skillsList = buildChecklist(skills, notes, set);
  return { skills: skillsList, summary: summarize(skillsList) };
}

const newestFirst = (a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id;

/** Called when a Ninja is renamed on the Active Ninjas tab, so their notes follow them. */
export function renameJrNotes(oldName, newName) {
  const key = nameKey(oldName);
  for (const n of conn.all("SELECT id, name FROM jr_notes")) {
    if (nameKey(n.name) === key) conn.run("UPDATE jr_notes SET name = ? WHERE id = ?", [newName, n.id]);
  }
}

// Every Ninja with at least one JR class: [{name, belt, sessions: [all their classes], notes: [newest first]}]
route("GET", "/api/jr-ninjas", () => {
  const people = new Map();
  for (const row of conn.all("SELECT * FROM active_ninjas ORDER BY id")) {
    const key = nameKey(row.name);
    if (!people.has(key)) people.set(key, { name: pyStr(row.name).trim(), uid: row.ninja_uid || "", belt: "", is_jr: false, sessions: [], notes: [] });
    const person = people.get(key);
    person.sessions.push(row);
    if (row.is_jr) person.is_jr = true;
    if (!person.belt && row.belt) person.belt = row.belt;
  }
  for (const note of conn.all("SELECT * FROM jr_notes")) {
    const person = people.get(nameKey(note.name));
    if (person) person.notes.push(note);
  }
  const sent = new Map(conn.all("SELECT uid, parent_link_sent FROM ninjas").map((n) => [n.uid, n.parent_link_sent || ""]));
  const skills = jrSkillList();
  return [...people.values()]
    .filter((p) => p.is_jr)
    .map(({ is_jr, ...p }) => {
      const notes = p.notes.sort(newestFirst);
      return { ...p, notes, parent_link_sent: sent.get(p.uid) || "", ...jrChecklist(p, notes, skills) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
});

// "2026-12-20" (a day someone picked) -> the time to save: now for today, else noon that day.
function sentDayToTime(day) {
  const [y, m, d] = (/^(\d{4})-(\d{2})-(\d{2})$/.exec(day) || []).slice(1).map(Number);
  const noon = new Date(y, m - 1, d, 12);
  if (isNaN(noon) || todayISO(noon) !== day) throw new ApiError("Pick the date the email was sent.");
  if (day > todayISO()) throw new ApiError("The date the email was sent can't be in the future.");
  return day === todayISO() ? new Date().toISOString() : noon.toISOString();
}

// The parent link email was opened for these Ninjas. Body: {uids}. The app can't see whether Send was
// pressed in Outlook, so opening the email is what counts as sent.
// With {date: "YYYY-MM-DD"} it records an email sent some other way; {date: ""} clears the record.
route("POST", "/api/jr-ninjas/parent-link-sent", ({ body }) => {
  requireAdmin("email parent links");
  const at = body.date === undefined ? new Date().toISOString() : body.date === "" ? "" : sentDayToTime(pyStr(body.date));
  for (const uid of Array.isArray(body.uids) ? body.uids : []) {
    conn.run("UPDATE ninjas SET parent_link_sent = ? WHERE uid = ?", [at || null, pyStr(uid)]);
  }
  return { ok: true, at };
});

// One Ninja's notes, newest first.
route("GET", "/api/jr-notes", ({ query }) => {
  const key = nameKey(query.name);
  return conn.all("SELECT * FROM jr_notes").filter((n) => nameKey(n.name) === key).sort(newestFirst);
});

// Body: {name, note, author}
route("POST", "/api/jr-notes", ({ body }) => {
  const name = pyStr(body.name).trim();
  const note = pyStr(body.note).trim();
  if (!name) throw new ApiError("Name is required.");
  if (!note) throw new ApiError("Write something first.");
  conn.run("INSERT INTO jr_notes (name, note, author) VALUES (?, ?, ?)", [name, note, pyStr(body.author).trim()]);
  return { ok: true };
});

// Body: {note} - fix a typo; who wrote it and when stay the same.
route("PUT", "/api/jr-notes/:id", ({ params, body }) => {
  const note = pyStr(body.note).trim();
  if (!note) throw new ApiError("A note can't be empty. Delete it instead.");
  if (!conn.get("SELECT id FROM jr_notes WHERE id = ?", [params.id])) throw new ApiError("That note no longer exists.", 404);
  conn.run("UPDATE jr_notes SET note = ? WHERE id = ?", [note, params.id]);
  return { ok: true };
});

route("DELETE", "/api/jr-notes/:id", ({ params }) => {
  conn.run("DELETE FROM jr_notes WHERE id = ?", [params.id]);
  return { ok: true };
});

// Body: {name, skill, status, author}. status "working" | "needs_work" | "done" sets it by hand;
// "" clears it, so the skill goes back to what the notes say.
route("PUT", "/api/jr-skills", ({ body }) => {
  const name = pyStr(body.name).trim();
  const skill = pyStr(body.skill).trim();
  const status = pyStr(body.status).trim();
  if (!name) throw new ApiError("Name is required.");
  if (!skill) throw new ApiError("Which skill?");
  if (status && !STATUSES.includes(status)) throw new ApiError("Unknown status.");
  const key = nameKey(name);
  const ninja = conn.get("SELECT uid FROM ninjas WHERE uid = ?", [pyStr(body.uid)]) ||
    conn.all("SELECT uid, name FROM ninjas").find((n) => nameKey(n.name) === key) || null;
  const existing = conn.all("SELECT * FROM jr_skills")
    .filter((r) => lower(r.skill) === lower(skill) && ((ninja && r.ninja_uid === ninja.uid) || (!r.ninja_uid && nameKey(r.name) === key)));
  conn.transaction(() => {
    existing.forEach((r) => conn.run("DELETE FROM jr_skills WHERE id = ?", [r.id]));
    if (status) {
      conn.run("INSERT INTO jr_skills (name, ninja_uid, skill, status, author) VALUES (?, ?, ?, ?, ?)",
        [name, ninja ? ninja.uid : null, skill, status, pyStr(body.author).trim()]);
    }
  });
  return { ok: true };
});

const lower = (s) => String(s || "").trim().toLowerCase();

// ---------------- JR session cards (printed, 6 per page) ----------------

/** JR Ninjas who come in on `day`, earliest class first: [{name, time_slot}]. */
function jrNinjasOn(day) {
  const seen = new Map();
  for (const row of conn.all("SELECT * FROM active_ninjas WHERE is_jr = 1 ORDER BY id")) {
    if (lower(row.day) !== lower(day)) continue;
    const key = row.ninja_uid || nameKey(row.name);
    const start = slotStartMinutes(row.time_slot) ?? 9999;
    if (!seen.has(key) || start < seen.get(key).start) seen.set(key, { name: pyStr(row.name).trim(), time_slot: pyStr(row.time_slot), start });
  }
  return [...seen.values()].sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
}

// What the Session cards window offers: days with JR classes, every skill, and the skills printed
// when nobody picks any.
route("GET", "/api/jr-session-cards/options", () => {
  const jrClasses = conn.all("SELECT * FROM active_ninjas WHERE is_jr = 1");
  const days = attendanceDays(jrClasses, getSetting("schedule_days", [])).filter((d) => d.ninjas > 0);
  const skills = jrSkillList().map((s) => ({ label: s.label, area: s.area }));
  return { days, skills, picked: cardSkills(skills.map((s) => s.label), []), max_skills: MAX_SKILLS, max_pages: MAX_PAGES };
});

// Body: {day ("" = blank cards), pages (blank cards only), skills: [names], portal: parent page address}
route("POST", "/api/jr-session-cards", async ({ body }) => {
  const day = pyStr(body.day).trim();
  const skills = cardSkills(jrSkillList(), Array.isArray(body.skills) ? body.skills : []);
  let names = [];
  if (day) {
    names = jrNinjasOn(day).map((p) => p.name);
    if (!names.length) throw new ApiError(`No JR Ninjas come in on ${day}.`);
  }
  const title = day ? `JR Session Cards - ${day}` : "JR Session Cards";
  return generateSessionCardsPdf({ names, pages: body.pages, skills, portal: pyStr(body.portal).trim(), title });
});
