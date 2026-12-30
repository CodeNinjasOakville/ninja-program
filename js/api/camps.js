// Camps page (admins only): the children signed up for each camp, imported from the camp schedule.
// Reading and comparing the file is in js/lib/camps.js. The shared database refuses this table to
// regular accounts too (policy admins_all on camp_signups in supabase/schema.sql).

import { conn } from "../core/db.js";
import { route } from "./router.js";
import { ApiError, pyStr } from "../lib/util.js";
import { requireAdmin } from "../core/role.js";
import { parseCSV } from "../lib/csv.js";
import { looksLikeOldExcel, looksLikeXlsx, readXlsx } from "../lib/xlsx_read.js";
import { campKey, campUid, compareCamps, FILE_FIELDS, groupCamps, parseCampSheets } from "../lib/camps.js";

const allRows = () => conn.all("SELECT * FROM camp_signups");
const short = (v, max = 200) => pyStr(v).trim().slice(0, max);

route("GET", "/api/camps", () => {
  requireAdmin("see the camps");
  return groupCamps(allRows());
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
