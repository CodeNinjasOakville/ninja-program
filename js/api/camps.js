// Camps page (admins only): the children signed up for each camp, imported from the camp schedule.
// Reading and comparing the file is in js/lib/camps.js. The shared database refuses this table to
// regular accounts too (policy admins_all on camp_signups and camp_materials in supabase/schema.sql).

import { conn, getSetting } from "../core/db.js";
import { route } from "./router.js";
import { ApiError, pyStr } from "../lib/util.js";
import { requireAdmin } from "../core/role.js";
import { parseCSV } from "../lib/csv.js";
import { looksLikeOldExcel, looksLikeXlsx, readXlsx } from "../lib/xlsx_read.js";
import { cleanMaterial, groupMaterials } from "../lib/camp_materials.js";
import { cleanFileName } from "../lib/print_queue.js";
import { generateCampRosterPdf } from "../pdf/camp_roster.js";
import { campKey, campUid, compareCamps, FILE_FIELDS, campNameKey, groupCamps, parseCampSheets, TINKERCAD_SETTING, usesTinkercad } from "../lib/camps.js";

const allRows = () => conn.all("SELECT * FROM camp_signups");
const short = (v, max = 200) => pyStr(v).trim().slice(0, max);

route("GET", "/api/camps", () => {
  requireAdmin("see the camps");
  return campsNow();
});

// Every camp, each with `tinkercad`: whether it uses Tinkercad (one answer per camp name, for every week).
function campsNow() {
  const rows = allRows(), saved = getSetting(TINKERCAD_SETTING, {});
  return groupCamps(rows).map((g) => ({ ...g, tinkercad: usesTinkercad(g.camp, saved, rows) }));
}

// Body: { camp, uses: true / false }. Class codes and nicknames already typed in are kept.
route("PUT", "/api/camps/tinkercad", ({ body }) => {
  requireAdmin("change what a camp uses");
  const key = campNameKey(short(body.camp));
  if (!key) throw new ApiError("Say which camp.");
  const value = { ...getSetting(TINKERCAD_SETTING, {}), [key]: !!body.uses };
  conn.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [TINKERCAD_SETTING, JSON.stringify(value)]);
  return { ok: true, tinkercad: !!body.uses };
});

async function readSheets(file) {
  if (!file) throw new ApiError("No file was uploaded.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (looksLikeOldExcel(bytes)) throw new ApiError("That is an old Excel (.xls) or password-protected file. In Excel choose Save As > Excel Workbook (.xlsx), and try again.");
  if (!looksLikeXlsx(bytes)) return [{ name: String(file.name || "The file").replace(/\.\w+$/, ""), rows: parseCSV(new TextDecoder().decode(bytes)) }];
  try { return await readXlsx(bytes); } catch (error) { throw new ApiError(error.message); }
}

// Step 1: what would change. Nothing is saved.
route("POST", "/api/camps/import", async ({ file }) => {
  requireAdmin("import a camp schedule");
  const { signups, sheets, warnings } = parseCampSheets(await readSheets(file));
  if (!signups.length) {
    throw new ApiError('No camp sign-ups were found. The sheet needs a row of headings with at least "Name of Camp" and "Ninja Name" (or "Child Name"), with one child per row below it.');
  }
  return { ...compareCamps(signups, allRows()), sheets, warnings, total: signups.length };
});

// Step 2: apply what was ticked. add: sign-ups, update: [{ uid, fields: {...} }], remove: [uid]
route("POST", "/api/camps/import/confirm", ({ body }) => {
  requireAdmin("import a camp schedule");
  let added = 0, updated = 0, removed = 0;
  conn.transaction(() => {
    const exists = (uid) => !!conn.get("SELECT 1 AS x FROM camp_signups WHERE uid = ?", [uid]);
    // A child joining a camp gets the class code it already has.
    const codeFor = (s, uid) => (allRows().find((r) => r.uid !== uid && r.class_code && campKey(r) === campKey(s)) || {}).class_code || "";
    for (const uid of body.remove || []) {
      if (!exists(uid)) continue;
      conn.run("DELETE FROM camp_signups WHERE uid = ?", [uid]);
      removed++;
    }
    for (const { uid, fields } of body.update || []) {
      const row = conn.get("SELECT * FROM camp_signups WHERE uid = ?", [pyStr(uid)]);
      const use = FILE_FIELDS.filter((f) => fields && f in fields && short(fields[f], 1000));
      if (!row || !use.length) continue;
      const next = { ...row };
      use.forEach((f) => { next[f] = short(fields[f], 1000); });
      if (campKey(next) !== campKey(row)) next.class_code = codeFor(next, row.uid);   // moved to another camp
      const cols = [...use, "class_code"];
      conn.run(`UPDATE camp_signups SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE uid = ?`, [...cols.map((c) => next[c]), row.uid]);
      updated++;
    }
    for (const s of body.add || []) {
      const row = { start_date: short(s.start_date, 10), end_date: short(s.end_date, 10), time_slot: short(s.time_slot) };
      FILE_FIELDS.forEach((f) => { row[f] = short(s[f], 1000); });
      if (!row.name || !row.camp) throw new ApiError("Every sign-up needs a child and a camp.");
      row.class_code = codeFor(row, "");
      row.nickname = "";
      row.uid = campUid(row, exists);
      const cols = Object.keys(row);
      conn.run(`INSERT INTO camp_signups (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, cols.map((c) => row[c]));
      added++;
    }
  });
  return { ok: true, added, updated, removed };
});

function updateAll(uids, column, value) {
  const list = [...new Set((Array.isArray(uids) ? uids : []).map(pyStr).filter(Boolean))];
  if (!list.length) throw new ApiError("No children were given.");
  conn.transaction(() => list.forEach((uid) => conn.run(`UPDATE camp_signups SET ${column} = ? WHERE uid = ?`, [value, uid])));
}

// The Tinkercad class code, shared by everyone in the camp.
route("PUT", "/api/camps/class-code", ({ body }) => {
  requireAdmin("change a camp's class code");
  const class_code = short(body.class_code, 60);
  updateAll(body.uids, "class_code", class_code);
  return { ok: true, class_code };
});

route("PUT", "/api/camps/nickname", ({ body }) => {
  requireAdmin("change a Tinkercad nickname");
  const nickname = short(body.nickname, 60);
  updateAll([body.uid], "nickname", nickname);
  return { ok: true, nickname };
});

// The parent email was opened in Outlook (the app can't tell whether Send was pressed).
route("POST", "/api/camps/email-sent", ({ body }) => {
  requireAdmin("email parents");
  const at = new Date().toISOString();
  updateAll(body.uids, "email_sent", at);
  return { ok: true, at };
});

route("POST", "/api/camps/remove", ({ body }) => {
  requireAdmin("remove camp sign-ups");
  const uids = [...new Set((Array.isArray(body.uids) ? body.uids : []).map(pyStr).filter(Boolean))];
  if (!uids.length) throw new ApiError("No children were given.");
  conn.transaction(() => uids.forEach((uid) => conn.run("DELETE FROM camp_signups WHERE uid = ?", [uid])));
  return { ok: true, removed: uids.length };
});

// Printable rosters. Body: { keys: [camp key] } (the `key` of each camp in GET /api/camps)
route("POST", "/api/camps/roster", async ({ body }) => {
  requireAdmin("print a camp roster");
  const keys = new Set(Array.isArray(body.keys) ? body.keys : []);
  const groups = campsNow().filter((g) => keys.has(g.key));
  if (!groups.length) throw new ApiError("There is no camp to print. It may have just been changed: refresh and try again.");
  return generateCampRosterPdf(groups);
});

// ---- Materials: files, links and notes kept with a camp's name (js/lib/camp_materials.js)

// Everything but the file itself, which can be large.
const MATERIAL_COLUMNS = "uid, camp, name, day, notes, link, file_name, file_type, file_size, created_at";

// A file already sent to the team is not kept in this browser: js/main.js says how to get it (async (uid) => base64 or null).
let fetchFile = async () => null;
export function setCampFileSource(fn) { fetchFile = fn; }

const getMaterial = (uid) => {
  const row = conn.get(`SELECT ${MATERIAL_COLUMNS} FROM camp_materials WHERE uid = ?`, [uid]);
  if (!row) throw new ApiError("That material is no longer here. Someone may have just deleted it.", 404);
  return row;
};

// [{ camp, scheduled, materials: [...] }], see groupMaterials
route("GET", "/api/camps/materials", () => {
  requireAdmin("see the camp materials");
  return groupMaterials(conn.all(`SELECT ${MATERIAL_COLUMNS} FROM camp_materials`), conn.all("SELECT DISTINCT camp FROM camp_signups ORDER BY camp").map((r) => r.camp));
});

// Body: { camp, name (title), day ("" = whole camp), notes, link, file: { name, type, data (base64) } }
route("POST", "/api/camps/materials", ({ body }) => {
  requireAdmin("add camp materials");
  const row = { uid: `m-${crypto.randomUUID()}`, ...cleanMaterial(body) };
  const cols = Object.keys(row);
  conn.run(`INSERT INTO camp_materials (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, cols.map((c) => row[c]));
  return { ok: true, uid: row.uid, name: row.name };
});

// Same body; the file is kept unless a new one is sent or remove_file is true.
route("PUT", "/api/camps/materials/:key", ({ params, body }) => {
  requireAdmin("change camp materials");
  const existing = getMaterial(params.key);
  const row = cleanMaterial(body, existing);
  const cols = Object.keys(row);
  conn.run(`UPDATE camp_materials SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE uid = ?`, [...cols.map((c) => row[c]), existing.uid]);
  return { ok: true, uid: existing.uid, name: row.name };
});

route("DELETE", "/api/camps/materials/:key", ({ params }) => {
  requireAdmin("delete camp materials");
  const { uid } = getMaterial(params.key);
  conn.run("DELETE FROM camp_materials WHERE uid = ?", [uid]);
  return { ok: true };
});

// { file_name, file_type, file_data (base64) }
route("GET", "/api/camps/materials/:key/file", async ({ params }) => {
  requireAdmin("open camp materials");
  const row = getMaterial(params.key);
  if (!row.file_size) throw new ApiError("There is no file with that.", 404);
  const data = conn.get("SELECT file_data FROM camp_materials WHERE uid = ?", [row.uid]).file_data || await fetchFile(row.uid);
  if (!data) throw new ApiError("That file could not be found. It may have just been removed or replaced: refresh and try again.", 404);
  return { file_name: cleanFileName(row.file_name), file_type: row.file_type || "", file_data: data };
});
