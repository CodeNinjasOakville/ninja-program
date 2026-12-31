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
import { setCampFileSource } from "../js/api/camps.js";
import { Sync } from "../js/sync/sync.js";
import { SupabaseClient, memoryStore } from "../js/sync/supabase.js";
import { setProfile, isAdmin, getProfile } from "../js/core/role.js";
import { loadTeam, setMember, loadActivity, restoreRow, canRestore, describeChange } from "../js/sync/admin_data.js";
import { createMockSupabase } from "./mock_supabase.mjs";
import { todayISO } from "../js/lib/util.js";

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
const dayFrom = (n) => { const [y, m, d] = todayISO().split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
await api(A, "POST", "/api/leads", { ninja_name: "Lead One", parent_name: "Pat", email: "pat@example.com", phone_number: "905-555-0101", gbs_date: dayFrom(3) });
await api(A, "POST", "/api/leads", { ninja_name: "Lead Two", gbs_date: todayISO() });
await api(A, "POST", "/api/leads", { ninja_name: "Past Lead", gbs_date: dayFrom(-1) });
await api(A, "POST", "/api/leads", { ninja_name: "Undated Lead" });
await api(A, "POST", "/api/active-ninjas/person", { name: "Mia Lee", belt: "White", family: { name: "Kim Lee", email: "kim@example.com", phone: "905-555-0102" },
  sessions: [{ day: "Monday", time_slot: "4:00", is_jr: true }, { day: "Tuesday", time_slot: "4:00" }] });
await api(A, "POST", "/api/active-ninjas/person", { name: "Bo King", sessions: [{ day: "Wednesday", time_slot: "5:00" }] });
await api(A, "PUT", "/api/drive-folders", { folders: [{ name: "Gold belts", url: "https://drive.google.com/drive/folders/abc" }] });
await sync(A);
// A new inquiry and a message, as the email function adds them.
const stamp = { created_at: "2026-10-09 12:00:00", updated_at: "2026-10-09T12:00:10.000Z", deleted: false };
mock.tables.leads.push({ ...mock.tables.leads[0], id: 900, entry_number: 900, ninja_name: "New Inquiry", inquiry_status: "new", ...stamp });
mock.tables.lead_messages.push({ id: 900, from_name: "Pat", body: "Can we move?", status: "new", received: null, reply_link: null, original: null, email_message_id: null, ...stamp });
await sync(A); await sync(B);
const names = (p) => local(p, "SELECT ninja_name FROM leads ORDER BY ninja_name").map((r) => r.ninja_name).join();

// ---- camps are for admins only
await api(A, "POST", "/api/camps/import/confirm", { add: [{ start_date: "2026-12-28", end_date: "2026-12-31", time_slot: "9:00 AM - 12:00 PM", name: "Camp Kid", camp: "3D Printing", email: "ck@example.com" }] });
await sync(A); await sync(B);
check("a camp sign-up reaches the server", server("camp_signups").length === 1 && server("camp_signups")[0].name === "Camp Kid");
check("a regular account is never sent camp sign-ups", local(B, "SELECT * FROM camp_signups").length === 0);
for (const [method, url] of [["GET", "/api/camps"], ["POST", "/api/camps/import"], ["POST", "/api/camps/import/confirm"], ["PUT", "/api/camps/class-code"], ["PUT", "/api/camps/nickname"], ["PUT", "/api/camps/tinkercad"], ["POST", "/api/camps/email-sent"], ["POST", "/api/camps/remove"],
  ["POST", "/api/camps/roster"], ["GET", "/api/camps/materials"], ["POST", "/api/camps/materials"], ["PUT", "/api/camps/materials/m-1"], ["DELETE", "/api/camps/materials/m-1"], ["GET", "/api/camps/materials/m-1/file"]]) {
  const { error } = await tryApi(B, method, url, {});
  check(`regular account: ${method} ${url} is refused`, error && error.status === 403, error && error.message);
}

// ---- camp materials: the file goes to the server once, and is fetched only when opened
const planText = Buffer.from("Lesson plan, day 1").toString("base64");
setCampFileSource((uid) => A.sync.fetchLate("camp_materials", uid));
const { uid: planUid } = await api(A, "POST", "/api/camps/materials", { camp: "3D Printing", name: "Lesson plan", file: { name: "plan.pdf", type: "application/pdf", data: planText } });
await api(A, "POST", "/api/camps/materials", { camp: "3D Printing", name: "Supplies", notes: "PLA" });
await sync(A); await sync(B);
const plan = () => server("camp_materials").find((m) => m.uid === planUid);
check("materials reach the server with their file", server("camp_materials").length === 2 && plan().file_data === planText);
check("the file is then forgotten here", local(A, "SELECT file_data FROM camp_materials WHERE uid = ?", [planUid])[0].file_data === null && !(as(A), A.sync.hasUnsentChanges()));
check("a regular account is never sent camp materials", local(B, "SELECT * FROM camp_materials").length === 0);
await api(A, "PUT", `/api/camps/materials/${planUid}`, { camp: "3D Printing", name: "Lesson plan v2", day: "1" });
await sync(A);
check("editing the title leaves the server's file alone", plan().name === "Lesson plan v2" && plan().file_data === planText, plan());
check("opening it fetches the file", (await api(A, "GET", `/api/camps/materials/${planUid}/file`)).file_data === planText);
check("a full copy of the data includes it", (as(A), (await A.sync.fetchAllLate()).some((v) => v.table === "camp_materials" && v.pk === "uid" && v.id === planUid && v.value === planText)));
check("the activity log names it, without the file", mock.activity.some((l) => l.table_name === "camp_materials" && l.label === "Lesson plan" && !("file_data" in l.changes)));
await api(A, "PUT", `/api/camps/materials/${planUid}`, { camp: "3D Printing", name: "Lesson plan", notes: "See Drive", remove_file: true });
await sync(A);
check("removing the file removes it on the server", plan().file_data === "" && !(as(A), A.sync.hasUnsentChanges()), plan());
await api(A, "DELETE", `/api/camps/materials/${planUid}`);
await sync(A);
check("deleting it deletes it for everyone", server("camp_materials").length === 1);

// ---- what a regular account gets
check("A has every lead and the message", names(A) === "Lead One,Lead Two,New Inquiry,Past Lead,Undated Lead" && local(A, "SELECT * FROM lead_messages").length === 1, names(A));
check("B's browser is only ever sent upcoming GBS", names(B) === "Lead One,Lead Two", names(B));
check("...and no messages from families", local(B, "SELECT * FROM lead_messages").length === 0);
check("B has the whole schedule", local(B, "SELECT * FROM active_ninjas").length === 3);
const bLeads = await api(B, "GET", "/api/leads?sort=gbs");
check("B sees the parent's phone but not their email", bLeads.length === 2 && bLeads.some((l) => l.phone_number === "905-555-0101") && bLeads.every((l) => l.email === ""), bLeads);
const bRoster = await api(B, "GET", "/api/active-ninjas");
const mia = local(B, "SELECT uid FROM ninjas WHERE name = 'Mia Lee'")[0].uid;
const bPage = await api(B, "GET", `/api/ninjas/${mia}`);
check("same on the schedule and a Ninja's page", bRoster.some((r) => r.family_phone === "905-555-0102") && bRoster.every((r) => !r.family_email) &&
  bPage.family.phone === "905-555-0102" && bPage.family.email === "", bPage.family);
check("A still sees emails", (await api(A, "GET", `/api/ninjas/${mia}`)).family.email === "kim@example.com" && (await api(A, "GET", "/api/leads")).some((l) => l.email === "pat@example.com"));

// ---- a GBS stops being upcoming, and a new one appears
const leadTwo = local(A, "SELECT * FROM leads WHERE ninja_name = 'Lead Two'")[0];
const undated = local(A, "SELECT * FROM leads WHERE ninja_name = 'Undated Lead'")[0];
await api(A, "PUT", `/api/leads/${leadTwo.id}`, { gbs_date: dayFrom(-2) });
await api(A, "PUT", `/api/leads/${undated.id}`, { gbs_date: dayFrom(5) });
await sync(A); await sync(B);
check("a GBS moved to the past leaves B's copy; a newly booked one arrives", names(B) === "Lead One,Undated Lead", names(B));
await api(A, "PUT", `/api/leads/${leadTwo.id}`, { gbs_date: todayISO() });
await api(A, "PUT", `/api/leads/${undated.id}`, { gbs_date: "" });
await sync(A); await sync(B);
check("...and back again", names(B) === "Lead One,Lead Two", names(B));
as(B); conn.run("UPDATE leads SET gbs_date = ? WHERE ninja_name = 'Lead Two'", [dayFrom(-1)]); takeDirty();
check("a GBS that passed since the last sync isn't shown", (await api(B, "GET", "/api/leads?sort=gbs")).map((l) => l.ninja_name).join() === "Lead One");
await sync(B);
check("a lead changed around the app is put back", local(B, "SELECT gbs_date FROM leads WHERE ninja_name = 'Lead Two'")[0].gbs_date === todayISO() &&
  server("leads").find((r) => r.ninja_name === "Lead Two").gbs_date === todayISO());

// ---- regular work still works for B
const miaClasses = local(B, "SELECT id FROM active_ninjas WHERE ninja_uid = ? ORDER BY day", [mia]);
await api(B, "POST", "/api/jr-notes", { name: "Mia Lee", note: "Working on loops", author: "B" });
await api(B, "POST", "/api/belts", { name: "Mia Lee", old_belt: "White", new_belt: "Yellow" });
await api(B, "POST", "/api/rewards/give", { name: "Mia Lee", ninja_bucks: 1 }).catch(() => {});
await sync(B);
check("B's belt-up and JR note are saved", server("belt_entries").some((r) => r.name === "Mia Lee" && r.new_belt === "Yellow") && server("jr_notes").length === 1);
check("the belt-up moves the Ninja's belt, on their record and classes", server("ninjas").find((r) => r.uid === mia).belt === "Yellow" &&
  server("active_ninjas").filter((r) => r.ninja_uid === mia).every((r) => r.belt === "Yellow"), server("active_ninjas"));
check("nothing was refused for ordinary work", B.refused.length === 0, B.refused);
// B records a belt-up while their copy of the class is out of date: the admin's change stays.
await sync(A);
await api(A, "PUT", `/api/active-ninjas/${miaClasses[0].id}`, { time_slot: "6:00" });
await sync(A);
await api(B, "POST", "/api/belts", { name: "Mia Lee", old_belt: "Yellow", new_belt: "Orange" });
await sync(B); await sync(B); await sync(A);
const moved = server("active_ninjas").find((r) => r.id === miaClasses[0].id);
check("a belt-up from an out-of-date screen doesn't undo an admin's class change", moved.time_slot === "6:00" && moved.belt === "Orange", moved);
check("...and both end up with the same class", [A, B].every((p) => { const r = local(p, "SELECT * FROM active_ninjas WHERE id = ?", [moved.id])[0]; return r.time_slot === "6:00" && r.belt === "Orange"; }));
check("still nothing refused", B.refused.length === 0, B.refused);

// ---- admin-only actions are refused in the app for B
const leadId = local(B, "SELECT id FROM leads WHERE ninja_name = 'Lead One'")[0].id;
const csv = { name: "x.csv", text: async () => "Name\nX" };
const rosterBefore = local(B, "SELECT * FROM active_ninjas").length;
for (const [label, args, words] of [
  ["add a lead", ["POST", "/api/leads", { ninja_name: "X" }], "add leads"],
  ["edit a lead", ["PUT", `/api/leads/${leadId}`, { comments: "x" }], "change leads"],
  ["paste leads", ["POST", "/api/leads/bulk", { text: "X" }], "add leads"],
  ["import leads", ["POST", "/api/leads/import", {}, csv], "import leads"],
  ["complete an inquiry", ["POST", `/api/leads/${leadId}/inquiry-done`], "inquiries"],
  ["complete all inquiries", ["POST", "/api/leads/inquiries/done", { all: true }], "inquiries"],
  ["read messages", ["GET", "/api/lead-messages"], "messages"],
  ["mark messages done", ["POST", "/api/lead-messages/done-all"], "messages"],
  ["mark a message done", ["POST", "/api/lead-messages/900/done"], "messages"],
  ["delete a lead", ["DELETE", `/api/leads/${leadId}`], "delete leads"],
  ["Delete Selected leads", ["POST", "/api/leads/bulk-delete", { ids: [leadId] }], "delete leads"],
  ["delete all leads", ["POST", "/api/leads/bulk-delete", { all: true }], "delete leads"],
  ["delete inquiries", ["POST", "/api/leads/inquiries/delete", { all: true }], "delete leads"],
  ["add a Ninja", ["POST", "/api/active-ninjas/person", { name: "X", sessions: [{ day: "Monday" }] }], "add Ninjas"],
  ["add a class", ["POST", "/api/active-ninjas", { name: "X" }], "add Ninjas"],
  ["change a class", ["PUT", `/api/active-ninjas/${miaClasses[0].id}`, { day: "Friday" }], "schedule"],
  ["paste Ninjas", ["POST", "/api/active-ninjas/bulk", { text: "X" }], "add Ninjas"],
  ["import from MyStudio", ["POST", "/api/active-ninjas/import", {}, csv], "MyStudio"],
  ["apply a MyStudio import", ["POST", "/api/active-ninjas/import/confirm", { missing: [mia] }], "MyStudio"],
  ["import belts", ["POST", "/api/belts/import", {}, csv], "import belts"],
  ["paste belt-ups", ["POST", "/api/belts/bulk", { text: "X" }], "belt-ups"],
  ["delete a class from the roster", ["DELETE", `/api/active-ninjas/${miaClasses[0].id}`], "roster"],
  ["Delete Selected on the roster", ["POST", "/api/active-ninjas/bulk-delete", { ids: [miaClasses[0].id] }], "roster"],
  ["delete the WHOLE roster", ["POST", "/api/active-ninjas/bulk-delete", { all: true }], "roster"],
  ["change Drive folders", ["PUT", "/api/drive-folders", { folders: [] }], "Drive folders"],
  ["change a Settings list", ["PUT", "/api/settings/gbs_types", { values: ["x"] }], "Settings"],
  ["change the message templates", ["PUT", "/api/message-templates", { templates: [] }], "templates"],
]) {
  const { error } = await tryApi(B, ...args);
  check(`B can't ${label} (app says why)`, error && error.status === 403 && /Only an admin/.test(error.message) && error.message.includes(words), error && error.message);
}
check("...and nothing changed", names(B) === "Lead One,Lead Two" && local(B, "SELECT * FROM active_ninjas").length === rosterBefore);

// ---- B gets around the app (writes to the local copy directly): the shared database refuses,
//      the change is put back here, and B's other changes in the same round still go through.
as(B);
conn.run("DELETE FROM leads WHERE id = ?", [leadId]);
conn.run("INSERT INTO leads (ninja_name, entry_number) VALUES ('Sneaky Lead', 99)");
conn.run("DELETE FROM active_ninjas WHERE ninja_uid = (SELECT uid FROM ninjas WHERE name = 'Bo King')");
conn.run("UPDATE active_ninjas SET day = 'Sunday' WHERE id = ?", [miaClasses[0].id]);
conn.run("INSERT INTO active_ninjas (name, day) VALUES ('Sneaky Ninja', 'Monday')");
conn.run("UPDATE settings SET value = '[]' WHERE key = 'drive_folders'");
conn.run("UPDATE settings SET value = '[\"Hacked\"]' WHERE key = 'gbs_types'");
conn.run("UPDATE families SET email = 'hacked@example.com'");
conn.run("DELETE FROM ninjas WHERE name = 'Bo King'");
conn.run("INSERT INTO jr_notes (name, note, author) VALUES ('Mia Lee', 'Second note', 'B')");
takeDirty();
await sync(B);
check("server still has the lead, and not the one B made up", server("leads").some((r) => r.id === leadId) && !server("leads").some((r) => r.ninja_name === "Sneaky Lead"));
check("server still has Bo King's class and record", server("active_ninjas").some((r) => r.name === "Bo King") && server("ninjas").some((r) => r.name === "Bo King"));
check("server kept the schedule and parent details", server("active_ninjas").find((r) => r.id === miaClasses[0].id).day !== "Sunday" &&
  !server("active_ninjas").some((r) => r.name === "Sneaky Ninja") && server("families").every((r) => r.email === "kim@example.com"));
check("server still has the Drive folder and the lists", JSON.parse(mock.tables.settings.find((r) => r.key === "drive_folders").value).length === 1 &&
  !mock.tables.settings.find((r) => r.key === "gbs_types").value.includes("Hacked"));
check("refused changes were put back in B's copy", names(B) === "Lead One,Lead Two" && local(B, "SELECT * FROM active_ninjas").length === rosterBefore &&
  local(B, "SELECT * FROM active_ninjas WHERE name = 'Bo King'").length === 1 && local(B, "SELECT * FROM ninjas WHERE name = 'Bo King'").length === 1 &&
  local(B, "SELECT * FROM active_ninjas WHERE day = 'Sunday'").length === 0 && local(B, "SELECT email FROM families")[0].email === "kim@example.com" &&
  JSON.parse(local(B, "SELECT value FROM settings WHERE key = 'drive_folders'")[0].value).length === 1 &&
  !local(B, "SELECT value FROM settings WHERE key = 'gbs_types'")[0].value.includes("Hacked"), local(B, "SELECT * FROM active_ninjas"));
check("B's other change in the same round was saved", server("jr_notes").some((r) => r.note === "Second note"));
check("sync is not stuck", B.sync.state === "synced", B.sync.lastError && B.sync.lastError.message);
check("B is told why, in plain words", B.refused.some((m) => /roster/.test(m)) && B.refused.some((m) => /add Ninjas/.test(m)) && B.refused.some((m) => /settings/.test(m)) &&
  B.refused.some((m) => /parent details/.test(m)) && B.refused.includes("Only an admin can do that.") && !B.refused.some((m) => /row-level/.test(m)), B.refused);
B.refused.length = 0;
await sync(B);
check("next round is quiet", B.refused.length === 0 && B.sync.state === "synced", B.refused);

// ---- the activity log
await api(A, "PUT", `/api/leads/${leadTwo.id}`, { parent_name: "Sam" });
await sync(A);
const log = await loadActivity(A.client);
check("log shows who added what", log.some((l) => l.who === "b@example.com" && l.action === "added" && l.table_name === "belt_entries" && l.label === "Mia Lee"));
check("refused changes are not in the log", !log.some((l) => l.who === "b@example.com" && (["leads", "families"].includes(l.table_name) || (["ninjas", "active_ninjas"].includes(l.table_name) && (l.action !== "changed" || Object.keys(l.changes).join() !== "belt")))), log.filter((l) => l.who === "b@example.com"));
check("log is newest first", log.length > 5 && log.every((l, i) => i === 0 || log[i - 1].id > l.id));
const onlyB = await loadActivity(A.client, { who: "b@example.com", table: "jr_notes" });
check("log filters by person and sheet", onlyB.filter((l) => l.action === "added").length === 2 && onlyB.every((l) => l.who === "b@example.com" && l.table_name === "jr_notes"), onlyB.length);
const older = await loadActivity(A.client, { before: log[2].id, limit: 2 });
check("log loads older lines", older.length === 2 && older[0].id < log[2].id);
check("B can't read the log", (await loadActivity(B.client)).length === 0);
const changed = log.find((l) => l.action === "changed" && l.table_name === "leads" && l.label === "Lead Two" && l.changes.parent_name);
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
await api(B, "POST", "/api/jr-notes", { name: "Mia Lee", note: "Written while locked", author: "B" });
await sync(B);
check("locked account: sync stops with a clear message", B.sync.state === "error" && B.sync.lastError.code === "LOCKED" && /locked by an admin/.test(B.sync.lastError.message), B.sync.lastError && B.sync.lastError.message);
check("locked account: told once, nothing sent", B.locked === 1 && !server("jr_notes").some((r) => r.note === "Written while locked"));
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
check("...and past leads, inquiries and messages are gone from that browser", names(B3) === "Lead One" && local(B3, "SELECT * FROM lead_messages").length === 0, names(B3));
await setMember(A.client, (await loadTeam(A.client)).find((m) => m.email === "b@example.com"), { role: "admin" });
await sync(B3);
check("promoted without signing in again: every lead and message arrives", names(B3) === "Lead One,New Inquiry,Past Lead,Undated Lead" && local(B3, "SELECT * FROM lead_messages").length === 1, names(B3));

// ---- when the parent link was last emailed: shared, and only an admin can record it
{
  const kid = local(A, "SELECT uid, name FROM ninjas ORDER BY uid")[0];
  mock.setRole("b@example.com", "staff");
  await sync(B3);
  const { at } = await api(A, "POST", "/api/jr-ninjas/parent-link-sent", { uids: [kid.uid] });
  await sync(A); await sync(B3);
  const sentFor = (p) => local(p, "SELECT parent_link_sent AS s FROM ninjas WHERE uid = ?", [kid.uid])[0].s;
  check("the date of the last parent link email reaches the others", !!at && sentFor(B3) === at, sentFor(B3));
  const no = await tryApi(B3, "POST", "/api/jr-ninjas/parent-link-sent", { uids: [kid.uid] });
  check("a regular account can't record one", no.error && /Only an admin/.test(no.error.message), no);
}

// ---- 3D prints for sale: an admin sets the price, a regular account can only sell
mock.setRole("b@example.com", "staff");
await sync(B3);
await api(A, "POST", "/api/prints", { name: "Print Kid", description: "Sale dragon", promised_date: dayFrom(-60) });
const saleId = local(A, "SELECT id FROM print_queue WHERE description = 'Sale dragon'")[0].id;
await api(A, "POST", `/api/prints/${saleId}/printed`, { printed_date: dayFrom(-40) });
await sync(A); await sync(B3);
const onServer = () => server("print_queue").find((r) => r.description === "Sale dragon");
const bSale = () => local(B3, "SELECT * FROM print_queue WHERE description = 'Sale dragon'")[0];
const noPrice = await tryApi(B3, "POST", `/api/prints/${bSale().id}/sale`, { price: 1 });
check("a regular account can't put a print up for sale", noPrice.error && /Only an admin/.test(noPrice.error.message), noPrice);
const noAdd = await tryApi(B3, "POST", "/api/prints/for-sale", { description: "Mine", price: 1 });
check("a regular account can't add one for sale", noAdd.error && /Only an admin/.test(noAdd.error.message), noAdd);
await api(A, "POST", "/api/prints/for-sale", { description: "Made to sell", price: 4 });
await sync(A); await sync(B3);
check("one added for sale reaches the regular account with its price", local(B3, "SELECT sale_price FROM print_queue WHERE description = 'Made to sell'")[0]?.sale_price === 4);
const noDays = await tryApi(B3, "PUT", "/api/settings/print_sale_days", { values: ["1"] });
check("a regular account can't change the number of days", noDays.error && /Only an admin/.test(noDays.error.message), noDays);
await api(A, "POST", `/api/prints/${local(A, "SELECT id FROM print_queue WHERE description = 'Sale dragon'")[0].id}/sale`, { price: 9 });
await sync(A); await sync(B3);
check("the price reaches the regular account", bSale().sale_price === 9, bSale());
as(B3); conn.run("UPDATE print_queue SET sale_price = 1 WHERE id = ?", [bSale().id]);
await sync(B3); await sync(B3);
check("a price changed by getting around the app is not kept, and is put back", onServer().sale_price === 9 && bSale().sale_price === 9, [onServer(), bSale()]);
const offSale = await tryApi(B3, "POST", `/api/prints/${bSale().id}/unsale`);
check("a regular account can't take it off sale", offSale.error && /Only an admin/.test(offSale.error.message));
await api(B3, "POST", `/api/prints/${bSale().id}/sold`, { name: "Buyer Kid" });
await sync(B3); await sync(A);
check("a regular account can sell it, and the admin sees who bought it", onServer().sold_to === "Buyer Kid" && onServer().sale_price === 9 &&
  local(A, "SELECT sold_to FROM print_queue WHERE description = 'Sale dragon'")[0].sold_to === "Buyer Kid", onServer());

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
for (const name of ["my_profile", "team_members", "set_member", "guard_admin_only", "gbs_day", "is_admin", "acting_as_admin"]) {
  check(`schema.sql defines ${name}`, new RegExp(`create or replace function public\\.${name}\\(`).test(sql));
}
check("schedule, parents and settings are guarded", /array\['ninjas', 'active_ninjas', 'families', 'settings'\] loop[\s\S]*?create trigger guard_admin_only before insert or update/.test(sql));
check("the price of a 3D print is guarded", /create or replace function public\.guard_print_sale\(/.test(sql) &&
  /create trigger guard_print_sale before insert or update on public\.print_queue/.test(sql));
const afterLoop = sql.slice(sql.indexOf("create policy team_all"));
for (const t of ["leads", "lead_messages", "camp_signups", "camp_materials"]) check(`${t}: the everyone-policy is replaced by an admins one`, afterLoop.includes(`drop policy if exists team_all on public.${t};`) && afterLoop.includes(`create policy admins_all on public.${t}`));
check("regular accounts read upcoming GBS only", /create policy staff_upcoming on public\.leads for select[\s\S]*?inquiry_status, ''\) <> 'new'[\s\S]*?gbs_day\(gbs_date/.test(sql));
check("first-admin SQL line is in the file", sql.includes("update public.profiles set role = 'admin' where email ="));

for (const p of [A, B, B2, B3]) p.sync.stop();
finish("admin + regular accounts");
