// Parsing for Active Ninjas CSV imports - port of schedule_import.py.
//
// Two formats are auto-detected:
//  1. The wide weekly "Session Schedule" export (day columns across the top,
//     time rows alternating with blocks of names).
//  2. A flat CSV with Name / Day / Time Slot / AI columns.
// Either way the result is a list of { name, day, time_slot, is_ai, is_jr }.

import { parseCSV } from "./csv.js";

const DAY_NAMES = new Set(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]);
const AI_MARKER_RE = /\s*\(\s*ai\s*\)\s*$/i;
const JR_MARKER_RE = /\s*\(\s*(?:scratch\s*)?(?:jr|junior)\.?\s*\)\s*$/i;
const TIME_CELL_RE = /\d{1,2}(:\d{2})?\s*(am|pm)/i;
const YES = ["yes", "true", "1", "y", "x"];

const FLAT_HEADER_ALIASES = {
  "name": "name",
  "ninja name": "name",
  "day": "day",
  "time slot": "time_slot",
  "time": "time_slot",
  "ai": "is_ai",
  "artificial intelligence": "is_ai",
  "jr": "is_jr",
  "junior": "is_jr",
  "scratchjr": "is_jr",
  "scratch jr": "is_jr",
  "belt": "belt",
  "current belt": "belt",
};

const cell = (v) => String(v == null ? "" : v);

// "Mia Lee (AI)" / "Mia Lee (JR)" -> [name, isAi, isJr]. Either marker, in any order.
function splitName(raw) {
  let name = cell(raw).trim();
  let isAi = false, isJr = false;
  for (let again = true; again;) {
    again = false;
    if (AI_MARKER_RE.test(name)) { isAi = again = true; name = name.replace(AI_MARKER_RE, "").trim(); }
    if (JR_MARKER_RE.test(name)) { isJr = again = true; name = name.replace(JR_MARKER_RE, "").trim(); }
  }
  return [name, isAi, isJr];
}

// Needs a row with at least two distinct day names - a flat CSV row only ever has one.
export function looksLikeScheduleGrid(rows) {
  for (const row of rows.slice(0, 3)) {
    const lowered = new Set(row.map((c) => cell(c).trim().toLowerCase()));
    let hits = 0;
    for (const d of DAY_NAMES) if (lowered.has(d)) hits++;
    if (hits >= 2) return true;
  }
  return false;
}

export function parseScheduleGrid(rows) {
  let headerRow = null;
  let headerIndex = -1;
  for (let idx = 0; idx < rows.length; idx++) {
    const lowered = rows[idx].map((c) => cell(c).trim().toLowerCase());
    if ([...DAY_NAMES].some((d) => lowered.includes(d))) {
      headerRow = rows[idx];
      headerIndex = idx;
      break;
    }
  }
  if (!headerRow) return [];

  const dayColumns = {};
  headerRow.forEach((c, i) => {
    const value = cell(c).trim();
    if (DAY_NAMES.has(value.toLowerCase())) dayColumns[i] = value;
  });
  const columns = Object.keys(dayColumns).map(Number);

  const entries = [];
  const currentTime = {};

  for (const row of rows.slice(headerIndex + 1)) {
    // Rows are classified (time row vs names row) rather than assumed to alternate,
    // so a blank spacer row can't shift later pairs out of alignment.
    const isTimeRow = columns.some(
      (col) => col < row.length && cell(row[col]).trim() && TIME_CELL_RE.test(cell(row[col]))
    );

    if (isTimeRow) {
      for (const col of columns) {
        const value = col < row.length ? cell(row[col]).trim() : "";
        if (value && TIME_CELL_RE.test(value)) currentTime[col] = value;
      }
      continue;
    }

    for (const col of columns) {
      const namesCell = col < row.length ? cell(row[col]).trim() : "";
      if (!namesCell) continue;
      const timeSlot = currentTime[col];
      if (!timeSlot) continue;

      for (const line of namesCell.split(/\r\n|\r|\n/)) {
        const [name, isAi, isJr] = splitName(line);
        if (!name) continue;
        entries.push({ name, day: dayColumns[col], time_slot: timeSlot, is_ai: isAi, is_jr: isJr });
      }
    }
  }
  return entries;
}

export function parseFlatCsv(rows) {
  if (!rows.length) return [];
  const headerMap = {};
  rows[0].forEach((c, i) => {
    const field = FLAT_HEADER_ALIASES[cell(c).trim().toLowerCase()];
    if (field) headerMap[i] = field;
  });
  if (!Object.values(headerMap).includes("name")) return [];

  const entries = [];
  for (const row of rows.slice(1)) {
    const entry = { name: "", day: "", time_slot: "", is_ai: false, is_jr: false };
    for (const [i, field] of Object.entries(headerMap)) {
      const value = Number(i) < row.length ? cell(row[i]).trim() : "";
      if (field === "is_ai") entry.is_ai = [...YES, "ai"].includes(value.toLowerCase());
      else if (field === "is_jr") entry.is_jr = [...YES, "jr"].includes(value.toLowerCase());
      else entry[field] = value;
    }
    const [name, aiFromName, jrFromName] = splitName(entry.name);
    entry.name = name;
    entry.is_ai = entry.is_ai || aiFromName;
    entry.is_jr = entry.is_jr || jrFromName;
    if (entry.name) entries.push(entry);
  }
  return entries;
}

// ---- MyStudio "All classes schedule" export (Attendance > Class schedule > Export) ----
// One row per Ninja per class per date, covering the next 14 days:
//   Date, Time, Class name, Participant name, Customer name, Email address, Phone number
// The same weekly class therefore shows up two or three times; those repeats are merged.

// "AI Academies" is the Artificial Intelligence class, so those sessions get the AI badge.
const AI_CLASS_RE = /^ai\b/i;
// "JR" is the younger Ninjas' class (also "Junior", "ScratchJr", "Scratch Jr"): the JR badge.
export const JR_CLASS_RE = /\b(?:scratch\s*)?(?:jr|junior)\b|scratchjr/i;

/** Minutes since midnight for the start of "04:00 PM" / "4 PM - 5 PM"; null if there is no time. */
export function slotStartMinutes(slot) {
  const m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(slot || "");
  if (!m) return null;
  let hour = parseInt(m[1], 10);
  let meridiem = (m[3] || "").toLowerCase();
  if (!meridiem) {
    const later = /(am|pm)/i.exec(slot);
    meridiem = later ? later[1].toLowerCase() : "";
  }
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  return hour * 60 + (m[2] ? parseInt(m[2], 10) : 0);
}

/** 960 -> "4:00 PM" */
export function formatStartTime(minutes) {
  const hour = Math.floor(minutes / 60);
  return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

// "JAKE RUAN" -> "Jake Ruan". Names that already have lower-case letters are left as typed.
export function tidyName(raw) {
  const name = cell(raw).trim().replace(/\s+/g, " ");
  if (!/[A-Z]/.test(name) || name !== name.toUpperCase()) return name;
  return name.toLowerCase().replace(/(^|[\s\-'])([a-z])/g, (_, lead, ch) => lead + ch.toUpperCase());
}

// Header (lower-case) -> what it holds. Customer = the parent / person paying; participant = the Ninja.
const CLASS_HEADER_ALIASES = {
  "date": "date", "time": "time", "class name": "class", "class": "class",
  "participant name": "participant", "participant": "participant",
  "customer name": "customer", "customer": "customer",
  "email address": "email", "email": "email", "customer email": "email",
  "phone number": "phone", "phone": "phone", "mobile phone": "phone", "customer phone": "phone",
  // A belt / rank column, if the export has one (MyStudio's rank & belt tracking).
  "rank": "rank", "belt": "rank", "current rank": "rank", "current belt": "rank", "rank name": "rank",
  "belt rank": "rank", "belt color": "rank", "belt colour": "rank", "program rank": "rank", "participant rank": "rank",
};

// For a list of Ninjas and their belts (no classes): who the row is about.
const RANK_LIST_NAME_ALIASES = {
  "participant name": "participant", "participant": "participant", "student name": "participant",
  "student": "participant", "member name": "participant", "member": "participant", "name": "participant",
  "ninja name": "participant", "ninja": "participant", "child name": "participant", "full name": "participant",
  "first name": "first", "participant first name": "first", "student first name": "first",
  "last name": "last", "participant last name": "last", "student last name": "last",
};

function classScheduleColumns(rows) {
  if (!rows.length) return null;
  const columns = {};
  rows[0].forEach((c, i) => {
    const field = CLASS_HEADER_ALIASES[cell(c).trim().toLowerCase()];
    if (field && !(field in columns)) columns[field] = i;
  });
  const need = ["date", "time", "class", "participant"];
  return need.every((h) => h in columns) ? columns : null;
}

export function looksLikeClassSchedule(rows) {
  return !!classScheduleColumns(rows);
}

/**
 * One entry per Ninja per weekly session:
 *   { name, day, start, is_ai, is_jr, classes: [...], family: { name, email, phone } }
 * family is the customer (parent) from the file; blank fields when the file doesn't say.
 */
export function parseClassSchedule(rows) {
  const columns = classScheduleColumns(rows);
  if (!columns) return [];
  const at = (row, field) => (field in columns && columns[field] < row.length ? cell(row[columns[field]]).trim() : "");

  const merged = new Map();
  for (const row of rows.slice(1)) {
    const name = tidyName(at(row, "participant"));
    if (!name) continue;
    const weekday = at(row, "date").split(",")[0].trim();
    const day = DAY_NAMES.has(weekday.toLowerCase()) ? weekday[0].toUpperCase() + weekday.slice(1).toLowerCase() : "";
    const start = slotStartMinutes(at(row, "time"));
    const className = at(row, "class");
    const family = { name: tidyName(at(row, "customer")), email: at(row, "email"), phone: at(row, "phone") };

    // Two children with the same name in different families stay apart.
    const who = `${name.toLowerCase()}|${family.email.toLowerCase() || family.phone.replace(/\D/g, "")}`;
    const key = `${who}|${day}|${start}`;
    if (!merged.has(key)) merged.set(key, { name, day, start, is_ai: false, is_jr: false, classes: [], family: { ...family }, rank: "" });
    const entry = merged.get(key);
    if (!entry.rank) entry.rank = at(row, "rank");
    for (const k of ["name", "email", "phone"]) if (!entry.family[k] && family[k]) entry.family[k] = family[k];
    if (AI_CLASS_RE.test(className)) entry.is_ai = true;
    if (JR_CLASS_RE.test(className)) entry.is_jr = true;
    if (className && !entry.classes.includes(className)) entry.classes.push(className);
  }
  return [...merged.values()];
}

function rankListColumns(rows) {
  if (!rows.length) return null;
  const columns = {};
  rows[0].forEach((c, i) => {
    const key = cell(c).trim().toLowerCase();
    const field = RANK_LIST_NAME_ALIASES[key] || CLASS_HEADER_ALIASES[key];
    if (field && !(field in columns)) columns[field] = i;
  });
  const hasName = "participant" in columns || ("first" in columns && "last" in columns);
  return hasName && "rank" in columns ? columns : null;
}

/** A list of Ninjas and their belts, e.g. a MyStudio member / rank export (no class times). */
export function looksLikeRankList(rows) {
  if (!rows.length || looksLikeClassSchedule(rows)) return false;
  // A roster file with Day / Time Slot columns is a roster, even if it also has a Belt column.
  const headers = rows[0].map((c) => cell(c).trim().toLowerCase());
  if (headers.some((h) => ["day", "time slot", "time"].includes(h))) return false;
  return !!rankListColumns(rows);
}

/** [{ name, rank, family: { name, email, phone } }], one per child (first row with a rank wins). */
export function parseRankList(rows) {
  const columns = rankListColumns(rows);
  if (!columns) return [];
  const at = (row, field) => (field in columns && columns[field] < row.length ? cell(row[columns[field]]).trim() : "");
  const out = new Map();
  for (const row of rows.slice(1)) {
    const name = tidyName(at(row, "participant") || `${at(row, "first")} ${at(row, "last")}`);
    if (!name) continue;
    const family = { name: tidyName(at(row, "customer")), email: at(row, "email"), phone: at(row, "phone") };
    const key = `${name.toLowerCase()}|${family.email.toLowerCase() || family.phone.replace(/\D/g, "")}`;
    const rank = at(row, "rank");
    if (!out.has(key)) out.set(key, { name, rank, family });
    else if (!out.get(key).rank && rank) out.get(key).rank = rank;
  }
  return [...out.values()];
}

// ---- MyStudio participants export (every student, one row per membership; no class times) ----
// Participant First / Last Name, Customer First / Last Name, Mobile Phone, Email, Rank, Membership, Status, ...

const PARTICIPANT_HEADERS = {
  "participant first name": "first", "participant last name": "last",
  "customer first name": "parentFirst", "customer last name": "parentLast",
  "mobile phone": "phone", "email": "email", "rank": "rank", "membership": "membership", "status": "status",
};

function participantColumns(rows) {
  if (!rows.length) return null;
  const columns = {};
  rows[0].forEach((c, i) => {
    const field = PARTICIPANT_HEADERS[cell(c).trim().toLowerCase()];
    if (field && !(field in columns)) columns[field] = i;
  });
  return ["first", "last", "status"].every((h) => h in columns) ? columns : null;
}

export function looksLikeParticipantList(rows) {
  return !!participantColumns(rows);
}

// "Cancelled", "Inactive", "Expired"... Anything else (Active, On Hold, blank) is still a student.
const LEFT_RE = /cancel|inactive|expired|terminated|completed|ended|former/i;
const hasLeft = (status) => LEFT_RE.test(status) && !/^active\b/i.test(status);

/**
 * One per child: { name, family: { name, email, phone }, rank, memberships: [...], status, left, is_ai, is_jr }.
 * A child with several memberships has left only when all of them are over.
 */
export function parseParticipantList(rows) {
  const columns = participantColumns(rows);
  if (!columns) return [];
  const at = (row, field) => (field in columns ? cell(row[columns[field]]).trim() : "");
  // Current memberships first, so their details win over an old cancelled one.
  const body = rows.slice(1);
  const ordered = [...body.filter((r) => !hasLeft(at(r, "status"))), ...body.filter((r) => hasLeft(at(r, "status")))];

  const out = new Map();
  for (const row of ordered) {
    const name = tidyName(`${at(row, "first")} ${at(row, "last")}`);
    if (!name) continue;
    const family = { name: tidyName(`${at(row, "parentFirst")} ${at(row, "parentLast")}`), email: at(row, "email"), phone: at(row, "phone") };
    const left = hasLeft(at(row, "status"));
    const key = `${name.toLowerCase()}|${family.email.toLowerCase() || family.phone.replace(/\D/g, "")}`;
    if (!out.has(key)) {
      out.set(key, { name, family, rank: "", memberships: [], status: at(row, "status"), left, is_ai: false, is_jr: false });
    }
    const person = out.get(key);
    if (left && !person.left) continue; // an old membership of a child who is still here
    if (!person.rank) person.rank = at(row, "rank");
    const membership = at(row, "membership");
    if (membership && !person.memberships.includes(membership)) person.memberships.push(membership);
    if (JR_CLASS_RE.test(membership)) person.is_jr = true;
    if (membership.split(/[:,]/).some((part) => AI_CLASS_RE.test(part.trim()))) person.is_ai = true;
  }
  return [...out.values()];
}

export function parseActiveNinjasCsv(rawText) {
  const allRows = parseCSV(rawText);
  if (!allRows.length) return [];
  // Blank rows are meaningful spacing in the grid format, so they are only dropped for flat files.
  if (looksLikeScheduleGrid(allRows)) return parseScheduleGrid(allRows);
  return parseFlatCsv(allRows.filter((row) => row.some((c) => cell(c).trim())));
}
