import { conn } from "../core/db.js";
import { route } from "./router.js";
import { bulkDelete, insertAll, readUpload, searchClause } from "./common.js";
import { ApiError, nonBlankLines, pyStr, splitBulkLine, todayISO } from "../lib/util.js";
import { readDicts } from "../lib/csv.js";
import { sortLeadsByGbs } from "../lib/gbs_sort.js";
import { emailKey, phoneKey } from "../lib/ninjas.js";
import { isAdmin, requireAdmin } from "../core/role.js";

export const LEAD_FIELDS = [
  "ninja_name", "parent_name", "phone_number", "email", "age",
  "gbs_type", "staff_name", "coding_experience", "comments",
  "gbs_date", "gbs_time", "post_gbs_follow_up", "gbs_completed",
];

// CSV header (lower-case) -> field. Lets a straight export of the old Google Sheet import as-is.
const LEAD_HEADER_ALIASES = {
  "ninja name": "ninja_name", "child name": "ninja_name", "name": "ninja_name",
  "parent name": "parent_name",
  "phone number": "phone_number", "phone": "phone_number",
  "email": "email", "email address": "email",
  "age": "age",
  "gbs type": "gbs_type",
  "staff name": "staff_name",
  "coding experience": "coding_experience",
  "comments": "comments",
  "gbs date": "gbs_date", "date of gbs": "gbs_date",
  "gbs time": "gbs_time", "time of gbs": "gbs_time",
  "post gbs follow-up?": "post_gbs_follow_up", "post gbs follow up": "post_gbs_follow_up",
  "post-gbs follow-up": "post_gbs_follow_up",
  "gbs completed?": "gbs_completed", "gbs completed": "gbs_completed",
};

// ---- Duplicate detection (same phone number or email; names are allowed to repeat) ----

// "(905) 555-1234", "905.555.1234" and "+1 905 555 1234" all become "9055551234" (see js/lib/ninjas.js).
export { phoneKey, emailKey };

// Remembers phone/email of every lead (existing plus anything added during this request)
// so one import can catch repeats both against the table and within the file itself.
function duplicateChecker() {
  const phones = new Map();
  const emails = new Map();
  const remember = (data, label) => {
    const p = phoneKey(data.phone_number), e = emailKey(data.email);
    if (p && !phones.has(p)) phones.set(p, label);
    if (e && !emails.has(e)) emails.set(e, label);
  };
  for (const row of conn.all("SELECT entry_number, ninja_name, phone_number, email FROM leads ORDER BY entry_number")) {
    remember(row, `existing entry #${row.entry_number} (${row.ninja_name})`);
  }
  return {
    remember,
    /** Returns e.g. "same phone number as existing entry #4 (Kim Lee)", or "" if no clash. */
    find(data) {
      const reasons = [];
      const p = phoneKey(data.phone_number), e = emailKey(data.email);
      if (p && phones.has(p)) reasons.push(`same phone number as ${phones.get(p)}`);
      if (e && emails.has(e)) reasons.push(`same email as ${emails.get(e)}`);
      return reasons.join("; ");
    },
  };
}

// Bulk add / CSV import: duplicates are skipped and reported, everything else is added.
function insertLeadsSkippingDuplicates(entries, label) {
  const checker = duplicateChecker();
  const duplicates = [];
  const fresh = [];
  const freshLabels = [];
  entries.forEach((entry, i) => {
    const name = pyStr(entry.ninja_name).trim();
    const clash = name ? checker.find(entry) : "";
    if (clash) {
      duplicates.push(`${label(i)}: skipped "${name}" - ${clash}.`);
      return;
    }
    if (name) checker.remember(entry, `${label(i)} of this file (${name})`);
    fresh.push(entry);
    freshLabels.push(label(i));
  });
  const result = insertAll(fresh, insertLead, (i) => freshLabels[i]);
  if (duplicates.length) result.duplicates = duplicates;
  return result;
}

export function insertLead(data) {
  const ninjaName = pyStr(data.ninja_name).trim();
  if (!ninjaName) throw new ApiError("Ninja Name is required.");

  const entryNumber = (conn.get("SELECT MAX(entry_number) AS m FROM leads").m || 0) + 1;
  const values = LEAD_FIELDS.map((f) => pyStr(data[f]).trim());
  values[0] = ninjaName;

  conn.run(
    `INSERT INTO leads (entry_number, ${LEAD_FIELDS.join(", ")}, lead_date) VALUES (?, ${LEAD_FIELDS.map(() => "?").join(", ")}, ?)`,
    [entryNumber, ...values, todayISO()]
  );
  return entryNumber;
}

// ?sort=gbs: upcoming GBS first (soonest at the top), then past, then no GBS date - see gbs_sort.js.
route("GET", "/api/leads", ({ query }) => {
  const search = (query.q || "").trim();
  let rows;
  if (search) {
    // Any column: name, parent, phone, email, comments, dates, entry #...
    const { where, params } = searchClause(["entry_number", ...LEAD_FIELDS, "lead_date"], search, "phone_number");
    rows = conn.all(`SELECT * FROM leads WHERE ${where} ORDER BY entry_number`, params);
  } else {
    rows = conn.all("SELECT * FROM leads ORDER BY entry_number");
  }
  // enrolled: the lead became a Ninja who has classes now (linked by js/lib/ninjas.js).
  const enrolled = new Set(conn.all("SELECT DISTINCT ninja_uid FROM active_ninjas WHERE ninja_uid IS NOT NULL").map((r) => r.ninja_uid));
  rows = rows.map((r) => ({ ...r, enrolled: !!r.ninja_uid && enrolled.has(r.ninja_uid) }));
  if (!isAdmin()) {
    // Regular accounts: upcoming GBS only, without email addresses. (The shared database only sends
    // them those leads; this covers one that has passed since the last sync.)
    return sortLeadsByGbs(rows, todayISO())
      .filter((r) => r.gbs_group === "upcoming" && r.inquiry_status !== "new")
      .map((r) => ({ ...r, email: "" }));
  }
  return query.sort === "gbs" ? sortLeadsByGbs(rows, todayISO()) : rows;
});

// A single add warns (409) about a duplicate; the form resends with allow_duplicate to add it anyway.
route("POST", "/api/leads", ({ body }) => {
  requireAdmin("add leads");
  if (!body.allow_duplicate && pyStr(body.ninja_name).trim()) {
    const clash = duplicateChecker().find(body);
    if (clash) throw new ApiError(`This looks like a duplicate: ${clash}.`, 409);
  }
  return { ok: true, entry_number: insertLead(body) };
});

route("POST", "/api/leads/bulk", ({ body }) => {
  requireAdmin("add leads");
  const lines = nonBlankLines(body.text);
  if (!lines.length) throw new ApiError("No entries were provided.");
  const entries = lines.map((line) => {
    const parts = splitBulkLine(line);
    return Object.fromEntries(LEAD_FIELDS.map((f, i) => [f, i < parts.length ? parts[i].trim() : ""]));
  });
  return insertLeadsSkippingDuplicates(entries, (i) => `Line ${i + 1}`);
});

route("POST", "/api/leads/import", async ({ file }) => {
  requireAdmin("import leads");
  const raw = await readUpload(file);
  const { fieldnames, records } = readDicts(raw);
  if (!fieldnames) throw new ApiError("CSV has no header row.");

  const headerMap = {};
  for (const header of fieldnames) {
    const field = LEAD_HEADER_ALIASES[String(header || "").trim().toLowerCase()];
    if (field) headerMap[header] = field;
  }
  if (!Object.values(headerMap).includes("ninja_name")) {
    throw new ApiError('Could not find a "Ninja Name" (or "Child Name") column in the CSV header.');
  }

  const entries = records.map((rec) =>
    Object.fromEntries(Object.entries(headerMap).map(([header, field]) => [field, pyStr(rec[header]).trim()]))
  );
  return insertLeadsSkippingDuplicates(entries, (i) => `Row ${i + 2}`); // row 1 is the header
});

route("PUT", "/api/leads/:id", ({ params, body }) => {
  requireAdmin("change leads");
  const existing = conn.get("SELECT * FROM leads WHERE id = ?", [params.id]);
  if (!existing) throw new ApiError("That entry no longer exists.", 404);

  const values = {};
  for (const f of LEAD_FIELDS) values[f] = pyStr(f in body ? body[f] : existing[f]).trim();
  if (!values.ninja_name) throw new ApiError("Ninja Name is required.");

  conn.run(
    `UPDATE leads SET ${LEAD_FIELDS.map((f) => `${f} = ?`).join(", ")} WHERE id = ?`,
    [...LEAD_FIELDS.map((f) => values[f]), params.id]
  );
  return { ok: true };
});

// A lead from an inquiry email has been checked: it becomes a normal lead (the original email is kept).
route("POST", "/api/leads/:id/inquiry-done", ({ params }) => {
  requireAdmin("work on new inquiries");
  if (!conn.get("SELECT id FROM leads WHERE id = ?", [params.id])) throw new ApiError("That entry no longer exists.", 404);
  conn.run("UPDATE leads SET inquiry_status = '' WHERE id = ?", [params.id]);
  return { ok: true };
});

// Several new inquiries at once: {ids: [...]} or {all: true}. Only ever touches leads that are
// still new inquiries, so "all" can never reach the rest of the Leads list.
function inquiryIds(body) {
  const all = conn.all("SELECT id FROM leads WHERE inquiry_status = 'new'").map((r) => r.id);
  if (body && body.all) return all;
  const wanted = new Set(((body && body.ids) || []).map(Number));
  const ids = all.filter((id) => wanted.has(id));
  if (!wanted.size) throw new ApiError("No inquiries were chosen.");
  return ids;
}

route("POST", "/api/leads/inquiries/done", ({ body }) => {
  requireAdmin("work on new inquiries");
  const ids = inquiryIds(body);
  conn.transaction(() => ids.forEach((id) => conn.run("UPDATE leads SET inquiry_status = '' WHERE id = ?", [id])));
  return { ok: true, count: ids.length };
});

route("POST", "/api/leads/inquiries/delete", ({ body }) => {
  requireAdmin("delete leads");
  const ids = inquiryIds(body);
  conn.transaction(() => ids.forEach((id) => conn.run("DELETE FROM leads WHERE id = ?", [id])));
  return { ok: true, deletedCount: ids.length };
});

route("DELETE", "/api/leads/:id", ({ params }) => {
  requireAdmin("delete leads");
  conn.run("DELETE FROM leads WHERE id = ?", [params.id]);
  return { ok: true };
});

route("POST", "/api/leads/bulk-delete", ({ body }) => {
  requireAdmin("delete leads");
  return bulkDelete("leads", body);
});

// ---- Text messages from families (CRM "new inbound text" emails, see supabase/functions/lead-inquiry)

/** "Michelle Tsui-DiBattista" -> ["michelle", "tsui", "dibattista"] */
const nameParts = (name) => String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);

/** Same person: the same name, or the same first name and the lead's last name is one of theirs. */
export function sameParent(fromName, parentName) {
  const a = nameParts(fromName), b = nameParts(parentName);
  if (!a.length || !b.length) return false;
  if (a.join(" ") === b.join(" ")) return true;
  return b.length > 1 && a[0] === b[0] && a.slice(1).includes(b[b.length - 1]);
}

/**
 * The lead's name as the CRM email gives it: "You have a new inbound text in CRM from <name>!",
 * else the From: under "Text Information". Read from the saved email itself, so messages saved
 * with the automated sender's name in from_name still show (and match) the right lead.
 * Falls back to from_name.
 */
export function messageLeadName(m) {
  const text = String(m.original || "").replace(/\r\n?/g, "\n");
  const intro = text.match(/new inbound text in CRM from\s+([^!\n]+?)\s*!/i);
  if (intro) return intro[1].trim();
  const info = text.search(/^\s*Text Information\s*$/im);
  if (info >= 0) {
    const from = text.slice(info).match(/^\s*From\s*:\s*(.+)$/im);
    if (from && from[1].trim()) return from[1].trim();
  }
  return String(m.from_name || "").trim();
}

// New messages, newest first: lead_name (the lead the CRM says it's from, the card's headline) and
// the leads with that parent name.
route("GET", "/api/lead-messages", () => {
  requireAdmin("see messages from families");
  const leads = conn.all("SELECT id, entry_number, ninja_name, parent_name, gbs_date, gbs_time FROM leads WHERE parent_name IS NOT NULL AND parent_name <> ''");
  return conn.all("SELECT id, from_name, received, body, reply_link, original, created_at FROM lead_messages WHERE status = 'new' ORDER BY id DESC")
    .map((m) => {
      const lead_name = messageLeadName(m);
      return { ...m, lead_name, leads: leads.filter((l) => sameParent(lead_name, l.parent_name)).sort((x, y) => y.id - x.id) };
    });
});

// Every new message dealt with at once: they leave the list (they are kept).
route("POST", "/api/lead-messages/done-all", () => {
  requireAdmin("work on messages from families");
  const count = conn.get("SELECT COUNT(*) AS c FROM lead_messages WHERE status = 'new'").c;
  conn.run("UPDATE lead_messages SET status = '' WHERE status = 'new'");
  return { ok: true, count };
});

// Someone has dealt with the message: it leaves the list (it is kept).
route("POST", "/api/lead-messages/:id/done", ({ params }) => {
  requireAdmin("work on messages from families");
  if (!conn.get("SELECT id FROM lead_messages WHERE id = ?", [params.id])) throw new ApiError("That message no longer exists.", 404);
  conn.run("UPDATE lead_messages SET status = '' WHERE id = ?", [params.id]);
  return { ok: true };
});
