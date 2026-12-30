// What the Admin page asks the shared database (no screen code here, so it can be tested).
// The server checks every one of these: a regular account gets "Only an admin can ..." back
// (team_members / set_member in supabase/schema.sql) or an empty activity log (admins_read policy).

import { SYNC_TABLES } from "../core/db.js";

// The sheets, as staff know them.
export const SHEET_NAMES = {
  ninjas: "Ninja records", families: "Families (parents)", active_ninjas: "Roster (classes)", leads: "Leads",
  belt_entries: "Belt-ups", receipts: "Rewards given", jr_notes: "JR notes", jr_skills: "JR skills",
  print_queue: "3D print queue", lead_messages: "Lead messages", settings: "Settings", profiles: "Team members",
  parent_codes: "Parent codes", camp_signups: "Camps", camp_materials: "Camp materials",
};
export const ACTION_NAMES = { added: "Added", changed: "Changed", deleted: "Deleted", restored: "Restored" };

// Columns people never need to see in the log.
const HIDDEN = new Set(["uid", "ninja_uid", "sold_to_uid", "family_uid", "inquiry_message_id", "email_message_id"]);
const FIELD_NAMES = {
  ninja_name: "child", name: "name", parent_name: "parent", phone_number: "phone", day: "day", time_slot: "time",
  is_ai: "AI", is_jr: "JR", old_belt: "old belt", new_belt: "new belt", reward_type: "reward", gbs_date: "GBS date",
  gbs_time: "GBS time", inquiry_status: "inquiry", value: "value", role: "role", locked: "locked",
  start_date: "starts", end_date: "ends", class_code: "class code", email_sent: "email opened",
};

export async function loadTeam(client) {
  return await client.rest("rpc/team_members", { method: "POST", body: {} });
}

export async function setMember(client, member, { role = member.role, locked = member.locked } = {}) {
  await client.rest("rpc/set_member", { method: "POST", body: { target: member.user_id, new_role: role, new_locked: !!locked } });
}

/** Newest first. Filters: who (email), table, day ("YYYY-MM-DD", local), action, before (an id, to load older ones). */
export async function loadActivity(client, { who = "", table = "", day = "", action = "", before = 0, limit = 100 } = {}) {
  const q = [`select=*`, `order=id.desc`, `limit=${limit}`];
  if (who) q.push(`who=eq.${encodeURIComponent(who)}`);
  if (table) q.push(`table_name=eq.${encodeURIComponent(table)}`);
  if (action) q.push(`action=eq.${encodeURIComponent(action)}`);
  if (before) q.push(`id=lt.${Number(before)}`);
  if (day) {
    const start = new Date(day + "T00:00:00");
    const end = new Date(start.getTime() + 86400000);
    q.push(`at=gte.${encodeURIComponent(start.toISOString())}`, `at=lt.${encodeURIComponent(end.toISOString())}`);
  }
  return await client.rest("activity_log?" + q.join("&"));
}

/** Can this log line be undone with Restore? (A deleted row of a sheet that keeps deleted rows.) */
export function canRestore(entry) {
  return entry.action === "deleted" && !!SYNC_TABLES[entry.table_name] && entry.table_name !== "settings";
}

/** Bring a deleted row back for everyone (it arrives in every browser with the next sync). */
export async function restoreRow(client, entry) {
  if (!canRestore(entry)) throw new Error("Only deleted rows can be restored.");
  const { pk } = SYNC_TABLES[entry.table_name];
  await client.rest(`${entry.table_name}?${pk}=eq.${encodeURIComponent(entry.row_key)}`, {
    method: "PATCH", headers: { Prefer: "return=minimal" }, body: { deleted: false },
  });
}

const show = (v) => {
  if (v === null || v === undefined || v === "") return "(blank)";
  if (v === true) return "yes";
  if (v === false) return "no";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 80 ? s.slice(0, 80) + "..." : s;
};

/** One short line for the log's "Details" column. */
export function describeChange(entry) {
  const c = entry.changes || {};
  const keys = Object.keys(c).filter((k) => !HIDDEN.has(k));
  const label = (k) => FIELD_NAMES[k] || k.replace(/_/g, " ");
  if (entry.action === "changed") {
    return keys.map((k) => {
      const [before, after] = Array.isArray(c[k]) ? c[k] : [null, c[k]];
      return `${label(k)}: ${show(before)} → ${show(after)}`;
    }).join("; ");
  }
  // Added / deleted: the row's values (the name is already in the Record column; 0 = "not AI / not JR").
  return keys.filter((k) => k !== "name" && k !== "ninja_name" && k !== "key" && c[k] !== 0)
    .map((k) => `${label(k)}: ${show(c[k])}`).join("; ");
}
