// Admin and regular accounts: an admin (A) and a regular account (B) share one (mock) Supabase
// that applies the same rules as supabase/schema.sql. Checks that admin-only actions are refused
// for B both in the app and when B gets around the app (writes straight to the local copy), that
// refused changes are put back without blocking other changes, locking, roles changing live,
// the activity log and Restore. (The SQL itself was checked against a real Postgres.)
import fs from "node:fs";
import path from "node:path";
import { check, finish, ROOT } from "./helpers.mjs";
import { openEmptyForSync, detachDatabase, attachDatabase, conn, takeDirty, SYNC_TABLES } from "../js/core/db.js";
import { handleRequest } from "../js/api/index.js";
import { Sync } from "../js/sync/sync.js";
import { SupabaseClient, memoryStore } from "../js/sync/supabase.js";
import { setProfile, isAdmin, getProfile } from "../js/core/role.js";
import { loadTeam, setMember, loadActivity, restoreRow, canRestore, describeChange } from "../js/sync/admin_data.js";
import { createMockSupabase } from "./mock_supabase.mjs";

const mock = createMockSupabase({ roles: { "a@example.com": "admin", "b@example.com": "staff" } });
let fakeNow = Date.parse("2026-10-09T12:00:00Z");
const makeClient = () => new SupabaseClient({ url: mock.url, anonKey: "anon", fetchFn: mock.fetch, store: memoryStore(), now: () => fakeNow });

let current = null;
function person(email, password) {
  const p = { email, client: makeClient(), db: null, sync: null, refused: [], locked: 0 };
  p.ready = async () => {
    await p.client.signIn(email, password);
    if (current) { current.db = detachDatabase(); current = null; }
    openEmptyForSync(); p.db = detachDatabase();
    p.sync = new Sync(p.client, { now: () => fakeNow, intervalMs: 1e9 });
    p.sync.onRefused((messages) => p.refused.push(...messages));
    p.sync.onLocked(() => { p.locked++; });
  };
  return p;
}
// The role in js/core/role.js belongs to whoever is "at the keyboard".
function as(p) {
  if (current !== p) { if (current) current.db = detachDatabase(); attachDatabase(p.db); p.db = null; current = p; }
  if (p.sync && p.sync.profile) setProfile(p.sync.profile);
  return p;
}
async function api(p, ...args) { as(p); const r = await handleRequest(...args); takeDirty(); return r; }
async function tryApi(p, ...args) { try { return { result: await api(p, ...args) }; } catch (error) { return { error }; } }
async function sync(p) { as(p); await p.sync.syncNow(); as(p); }
const local = (p, sql, params) => (as(p), conn.all(sql, params));
const server = (t) => mock.tables[t].filter((r) => !r.deleted);

const A = person("a@example.com", "passw0rd-long-1"), B = person("b@example.com", "passw0rd-long-2");
await A.ready(); await B.ready();
as(A); await A.sync.start();
as(B); await B.sync.start();

check("A is an admin", (as(A), isAdmin()) && A.sync.profile.role === "admin");
check("B is a regular account", (as(B), !isAdmin()) && getProfile().role === "staff" && B.sync.profile.email === "b@example.com");

// ---- shared data to work on
await api(A, "POST", "/api/leads", { ninja_name: "Lead One", parent_name: "Pat" });
await api(A, "POST", "/api/leads", { ninja_name: "Lead Two" });
await api(A, "POST", "/api/active-ninjas/person", { name: "Mia Lee", sessions: [{ day: "Monday", time_slot: "4:00" }, { day: "Tuesday", time_slot: "4:00" }] });
await api(A, "POST", "/api/active-ninjas/person", { name: "Bo King", sessions: [{ day: "Wednesday", time_slot: "5:00" }] });
await api(A, "PUT", "/api/drive-folders", { folders: [{ name: "Gold belts", url: "https://drive.google.com/drive/folders/abc" }] });
await sync(A); await sync(B);
check("B received A's data", local(B, "SELECT * FROM leads").length === 2 && local(B, "SELECT * FROM active_ninjas").length === 3);

// ---- regular work still works for B
await api(B, "POST", "/api/leads", { ninja_name: "Lead From B" });
const mia = local(B, "SELECT uid FROM ninjas WHERE name = 'Mia Lee'")[0].uid;
const miaClasses = local(B, "SELECT id FROM active_ninjas WHERE ninja_uid = ? ORDER BY day", [mia]);
await api(B, "POST", "/api/jr-notes", { name: "Mia Lee", note: "Working on loops", author: "B" });
await api(B, "POST", "/api/active-ninjas/person", { uid: mia, name: "Mia Lee", sessions: [{ id: miaClasses[0].id, day: "Monday", time_slot: "4:00" }, { day: "Friday", time_slot: "4:00" }] });
await sync(B);
check("B's ordinary changes are saved (lead, JR note)", server("leads").some((r) => r.ninja_name === "Lead From B") && server("jr_notes").length === 1);
check("B can move a Ninja to another class (one removed, one added)",
  server("active_ninjas").filter((r) => r.ninja_uid === mia).map((r) => r.day).sort().join() === "Friday,Monday", server("active_ninjas").map((r) => r.day));
check("nothing was refused for ordinary work", B.refused.length === 0, B.refused);

// ---- admin-only actions are refused in the app for B
const leadId = local(B, "SELECT id FROM leads WHERE ninja_name = 'Lead One'")[0].id;
for (const [label, args, words] of [
  ["delete a lead", ["DELETE", `/api/leads/${leadId}`], "delete leads"],
  ["Delete Selected leads", ["POST", "/api/leads/bulk-delete", { ids: [leadId] }], "delete leads"],
  ["delete all leads", ["POST", "/api/leads/bulk-delete", { all: true }], "delete leads"],
  ["delete inquiries", ["POST", "/api/leads/inquiries/delete", { all: true }], "delete leads"],
  ["delete a class from the roster", ["DELETE", `/api/active-ninjas/${miaClasses[0].id}`], "roster"],
  ["Delete Selected on the roster", ["POST", "/api/active-ninjas/bulk-delete", { ids: [miaClasses[0].id] }], "roster"],
  ["delete the WHOLE roster", ["POST", "/api/active-ninjas/bulk-delete", { all: true }], "roster"],
  ["change Drive folders", ["PUT", "/api/drive-folders", { folders: [] }], "Drive folders"],
  ["change a Settings list", ["PUT", "/api/settings/gbs_types", { values: ["x"] }], "Settings"],
  ["remove Ninjas missing from a MyStudio file", ["POST", "/api/active-ninjas/import/confirm", { missing: [mia] }], "roster"],
]) {
  const { error } = await tryApi(B, ...args);
  check(`B can't ${label} (app says why)`, error && error.status === 403 && /Only an admin/.test(error.message) && error.message.includes(words), error && error.message);
}
check("...and nothing changed", local(B, "SELECT * FROM leads").length === 3 && local(B, "SELECT * FROM active_ninjas").length === 3);
const editAll = await tryApi(B, "POST", "/api/active-ninjas/import/confirm", { updates: [{ uid: mia, remove: local(B, "SELECT id FROM active_ninjas WHERE ninja_uid = ?", [mia]) }] });
check("B can't remove all of a Ninja's classes through the import either", editAll.error && editAll.error.status === 403 && local(B, "SELECT * FROM active_ninjas WHERE ninja_uid = ?", [mia]).length === 2, editAll.error && editAll.error.message);

// ---- B gets around the app (writes to the local copy directly): the shared database refuses,
//      the change is put back here, and B's other changes in the same round still go through.
as(B);
conn.run("DELETE FROM leads WHERE id = ?", [leadId]);
conn.run("DELETE FROM active_ninjas WHERE ninja_uid = (SELECT uid FROM ninjas WHERE name = 'Bo King')");
conn.run("UPDATE settings SET value = '[]' WHERE key = 'drive_folders'");
conn.run("UPDATE settings SET value = '[\"Hacked\"]' WHERE key = 'gbs_types'");
conn.run("DELETE FROM ninjas WHERE name = 'Bo King'");
conn.run("INSERT INTO jr_notes (name, note, author) VALUES ('Mia Lee', 'Second note', 'B')");
takeDirty();
await sync(B);
check("server still has the lead", server("leads").some((r) => r.id === leadId));
check("server still has Bo King's class and record", server("active_ninjas").some((r) => r.name === "Bo King") && server("ninjas").some((r) => r.name === "Bo King"));
check("server still has the Drive folder and the lists", JSON.parse(mock.tables.settings.find((r) => r.key === "drive_folders").value).length === 1 &&
  !mock.tables.settings.find((r) => r.key === "gbs_types").value.includes("Hacked"));
check("refused changes were put back in B's copy", local(B, "SELECT * FROM leads WHERE id = ?", [leadId]).length === 1 &&
  local(B, "SELECT * FROM active_ninjas WHERE name = 'Bo King'").length === 1 && local(B, "SELECT * FROM ninjas WHERE name = 'Bo King'").length === 1 &&
  JSON.parse(local(B, "SELECT value FROM settings WHERE key = 'drive_folders'")[0].value).length === 1 &&
  !local(B, "SELECT value FROM settings WHERE key = 'gbs_types'")[0].value.includes("Hacked"));
check("B's other change in the same round was saved", server("jr_notes").some((r) => r.note === "Second note"));
check("sync is not stuck", B.sync.state === "synced", B.sync.lastError && B.sync.lastError.message);
check("B is told why", B.refused.some((m) => /Only an admin can delete leads/.test(m)) && B.refused.some((m) => /roster/.test(m)) &&
  B.refused.some((m) => /settings/.test(m)) && B.refused.some((m) => /Ninja records/.test(m)), B.refused);
B.refused.length = 0;
await sync(B);
check("next round is quiet", B.refused.length === 0 && B.sync.state === "synced", B.refused);

// ---- the activity log
const fromB = local(B, "SELECT id FROM leads WHERE ninja_name = 'Lead From B'")[0].id;
await api(B, "PUT", `/api/leads/${fromB}`, { ninja_name: "Lead From B", parent_name: "Sam" });
await sync(B);
const log = await loadActivity(A.client);
check("log shows who added what", log.some((l) => l.who === "b@example.com" && l.action === "added" && l.table_name === "leads" && l.label === "Lead From B"));
check("log shows B moving a class", log.some((l) => l.who === "b@example.com" && l.action === "deleted" && l.table_name === "active_ninjas"));
check("refused changes are not in the log", !log.some((l) => l.who === "b@example.com" && (l.table_name === "leads" || l.table_name === "ninjas") && l.action === "deleted"));
check("log is newest first", log.length > 5 && log.every((l, i) => i === 0 || log[i - 1].id > l.id));
const onlyB = await loadActivity(A.client, { who: "b@example.com", table: "jr_notes" });
check("log filters by person and sheet", onlyB.filter((l) => l.action === "added").length === 2 && onlyB.every((l) => l.who === "b@example.com" && l.table_name === "jr_notes"), onlyB.length);
const older = await loadActivity(A.client, { before: log[2].id, limit: 2 });
check("log loads older lines", older.length === 2 && older[0].id < log[2].id);
check("B can't read the log", (await loadActivity(B.client)).length === 0);
const changed = log.find((l) => l.action === "changed" && l.table_name === "leads" && l.label === "Lead From B");
check("a change reads as before → after", changed && describeChange(changed) === "parent: (blank) → Sam", [changed, changed && describeChange(changed)]);

// ---- Restore a deleted row (admin)
await api(A, "DELETE", `/api/leads/${leadId}`);
await sync(A);
check("admin deletes a lead", !server("leads").some((r) => r.id === leadId));
const del = (await loadActivity(A.client, { table: "leads", action: "deleted" }))[0];
check("the delete is in the log with who did it", del && del.who === "a@example.com" && del.label === "Lead One" && canRestore(del), del);
check("description of a deleted lead shows its details", describeChange(del).includes("parent: Pat"), describeChange(del));
await sync(B);
check("B's copy loses it", local(B, "SELECT * FROM leads WHERE id = ?", [leadId]).length === 0);
await restoreRow(A.client, del);
await sync(A); await sync(B);
check("Restore brings it back for everyone", server("leads").some((r) => r.id === leadId) &&
  local(A, "SELECT * FROM leads WHERE id = ?", [leadId]).length === 1 && local(B, "SELECT * FROM leads WHERE id = ?", [leadId]).length === 1);
check("Restore is logged", (await loadActivity(A.client, { action: "restored" })).some((l) => l.row_key === String(leadId) && l.who === "a@example.com"));
let restoreErr = null; try { await restoreRow(A.client, { action: "changed", table_name: "leads", row_key: "1" }); } catch (e) { restoreErr = e; }
check("only deleted rows can be restored", !!restoreErr && !canRestore({ action: "deleted", table_name: "settings" }));

// ---- team members
let team = await loadTeam(A.client);
check("admin sees the team", team.length === 2 && team.find((m) => m.is_me).email === "a@example.com");
let denied = null; try { await loadTeam(B.client); } catch (e) { denied = e; }
check("B can't see the team list", denied && denied.status === 403, denied && denied.message);
denied = null; try { await setMember(B.client, team.find((m) => m.email === "b@example.com"), { role: "admin" }); } catch (e) { denied = e; }
check("B can't make themself an admin", denied && denied.status === 403 && mock.profiles["b@example.com"].role === "staff");
denied = null; try { await setMember(A.client, team.find((m) => m.is_me), { role: "staff" }); } catch (e) { denied = e; }
check("admin can't demote themself", denied && /yourself/.test(denied.message) && mock.profiles["a@example.com"].role === "admin");
denied = null; try { await setMember(A.client, team.find((m) => m.is_me), { locked: true }); } catch (e) { denied = e; }
check("admin can't lock themself", denied && /yourself/.test(denied.message));

// ---- locking
await setMember(A.client, team.find((m) => m.email === "b@example.com"), { locked: true });
await api(B, "POST", "/api/leads", { ninja_name: "Written while locked" });
await sync(B);
check("locked account: sync stops with a clear message", B.sync.state === "error" && B.sync.lastError.code === "LOCKED" && /locked by an admin/.test(B.sync.lastError.message), B.sync.lastError && B.sync.lastError.message);
check("locked account: told once, nothing sent", B.locked === 1 && !server("leads").some((r) => r.ninja_name === "Written while locked"));
check("lock is in the log", (await loadActivity(A.client, { table: "profiles" })).some((l) => l.label === "b@example.com" && l.changes.locked[1] === true));
team = await loadTeam(A.client);
check("team list shows B locked", team.find((m) => m.email === "b@example.com").locked === true);
const B2 = person("b@example.com", "passw0rd-long-2");
await B2.ready();
let startErr = null; try { as(B2); await B2.sync.start(); } catch (e) { startErr = e; }
check("locked account can't load the team's data when signing in again", startErr && startErr.code === "LOCKED", startErr && startErr.message);

// ---- unlock + promote: B's role changes on the next sync, no reload needed
await setMember(A.client, team.find((m) => m.email === "b@example.com"), { role: "admin", locked: false });
const B3 = person("b@example.com", "passw0rd-long-2");
await B3.ready();
as(B3); await B3.sync.start();
check("unlocked + promoted account loads and is an admin", (as(B3), isAdmin()) && B3.sync.profile.role === "admin");
const bLead = local(B3, "SELECT id FROM leads WHERE ninja_name = 'Lead Two'")[0].id;
await api(B3, "DELETE", `/api/leads/${bLead}`);
await sync(B3);
check("the new admin can delete a lead", !server("leads").some((r) => r.id === bLead) && B3.refused.length === 0, B3.refused);
await setMember(A.client, (await loadTeam(A.client)).find((m) => m.email === "b@example.com"), { role: "staff" });
await sync(B3);
check("demoted on the next sync", (as(B3), !isAdmin()) && B3.sync.profile.role === "staff");

// ---- the website was published before the database upgrade: a clear message
const old = createMockSupabase();
const oldFetch = async (url, init) => (/\/rpc\/my_profile/.test(url)
  ? { ok: false, status: 404, text: async () => JSON.stringify({ code: "PGRST202", message: "Could not find the function public.my_profile without parameters in the schema cache" }) }
  : old.fetch(url, init));
const oc = new SupabaseClient({ url: old.url, anonKey: "anon", fetchFn: oldFetch, store: memoryStore() });
await oc.signIn("a@example.com", "passw0rd-long-1");
if (current) { current.db = detachDatabase(); current = null; }
openEmptyForSync();
let upErr = null; try { await new Sync(oc).start(); } catch (e) { upErr = e; }
check("old database: sign-in says to run supabase/schema.sql", upErr && /one-time upgrade/.test(upErr.message), upErr && upErr.message);

// ---- schema.sql has the rules the app relies on (the SQL itself was run against Postgres while building)
const sql = fs.readFileSync(path.join(ROOT, "supabase/schema.sql"), "utf8");
const loop = sql.match(/foreach t in array array\[([^\]]+)\] loop[\s\S]*?create policy team_all[^\n]*\n/);
check("every synced table gets the activity log + member-only policy", loop && Object.keys(SYNC_TABLES).every((t) => loop[1].includes(`'${t}'`)) && /is_member\(\)/.test(loop[0]) && /log_activity/.test(loop[0]));
for (const name of ["my_profile", "team_members", "set_member", "guard_admin_only", "guard_roster", "is_admin", "acting_as_admin"]) {
  check(`schema.sql defines ${name}`, new RegExp(`create or replace function public\\.${name}\\(`).test(sql));
}
for (const t of ["leads", "ninjas", "families", "settings"]) check(`admin-only guard on ${t}`, sql.includes(`create trigger guard_admin_only before ${t === "settings" ? "insert or update" : "update"} on public.${t}`));
check("roster guard on active_ninjas", sql.includes("create trigger guard_roster after update on public.active_ninjas"));
check("first-admin SQL line is in the file", sql.includes("update public.profiles set role = 'admin' where email ="));

for (const p of [A, B, B2, B3]) p.sync.stop();
finish("admin + regular accounts");
