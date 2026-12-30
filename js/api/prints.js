// The 3D print queue (Belts & Rewards -> 3D prints, and each Ninja's profile).
// One row per print promised to a Ninja: what it is, where the model is (link and/or a small file
// kept in the row, like every other shared sheet), the date it was promised, and the date it was
// printed (blank while it is waiting) and the date it was handed out. Rules are in js/lib/print_queue.js.
// Lists: the queue (not printed), "to hand out" (printed, not given yet), "for sale" and "handed out".
//
// For sale: a print that waited under "to hand out" for the days set in Settings (30 to start with)
// can be put up for sale by an admin for a price in Ninja Bucks (sale_price). Any staff member can then
// sell it to another Ninja (sold_to, given_date). Selling never changes Rewards owed for anyone: the Ninja
// it was printed for is still owed their print, and the buyer's coins are taken by hand.
// An admin can also add a print straight to "for sale": it was printed for nobody, so its name is "".
//
// The queue does NOT change "3D prints owed" on Rewards owed by itself. Marking a print as handed
// out only records it as given when record_given is sent (staff confirm it), which adds a normal
// "3D Print" row to Rewards given (and can be undone there like any other).

import { conn, getSetting } from "../core/db.js";
import { requireAdmin } from "../core/role.js";
import { route } from "./router.js";
import { ApiError, pyStr, todayISO } from "../lib/util.js";
import { nameKey } from "../lib/belt_match.js";
import { ninjasNamed } from "../lib/ninjas.js";
import { getSummary } from "../lib/rewards.js";
import {
  MAX_FILE_BYTES, MAX_SALE_PRICE, SALE_DAYS_SETTING, base64Size, cleanDate, cleanFileName, cleanLink, daysBetween, givenOrder,
  printedOrder, queueOrder, saleDaysFrom, saleOrder, sizeText, wholeNumber,
} from "../lib/print_queue.js";

// Everything but the file itself (which can be large): lists never load it.
const LIST_COLUMNS = "id, name, ninja_uid, description, model_link, file_name, file_type, file_size, promised_date, printed_date, given_date, " +
  "sale_price, sale_date, sold_to, sold_to_uid, created_at";

const HAS_FILE = "(COALESCE(file_size, 0) > 0) AS has_file";

// A file already sent to the team is not kept in this browser: js/main.js says how to get it (async (id) => base64 or null).
let fetchFile = async () => null;
export function setPrintFileSource(fn) { fetchFile = fn; }

const saleDays = () => saleDaysFrom(getSetting(SALE_DAYS_SETTING, null));
const isForSale = (r) => !!(r.printed_date && !r.given_date && r.sale_price);

/** 3D prints still owed on Rewards owed, by Ninja name (case/spacing ignored). */
function printsOwedByName() {
  const owed = new Map();
  for (const row of getSummary(conn).rows) owed.set(nameKey(row.name), { name: row.name, prints: row.prints_remaining });
  return owed;
}

/**
 * Every print, each with has_file, its place in the queue (1 = up next) and, if queued, days waited.
 * {queued: [printing order], to_give: [printed, not handed out; oldest printed first],
 *  for_sale: [longest up for sale first], given: [handed out or sold, newest first], sale_days}
 * to_give rows have can_sell: waited long enough for an admin to put them up for sale.
 */
export function listPrints() {
  const rows = conn.all(`SELECT ${LIST_COLUMNS}, ${HAS_FILE} FROM print_queue`);
  const today = todayISO();
  const queued = rows.filter((r) => !r.printed_date).sort(queueOrder);
  const toGive = rows.filter((r) => r.printed_date && !r.given_date && !isForSale(r)).sort((a, b) => printedOrder(b, a));
  const forSale = rows.filter(isForSale).sort(saleOrder);
  const days = saleDays();
  const given = rows.filter((r) => r.printed_date && r.given_date).sort(givenOrder);
  const owed = printsOwedByName();
  queued.forEach((r, i) => {
    r.position = i + 1;
    r.waiting_days = daysBetween(r.promised_date, today);
  });
  [...toGive, ...forSale].forEach((r) => { r.waiting_days = daysBetween(r.printed_date, today); });
  toGive.forEach((r) => { r.can_sell = r.waiting_days >= days; });
  // The buyer's name follows their Ninja record, so renaming them renames them here too.
  const names = new Map(rows.some((r) => r.sold_to_uid) ? conn.all("SELECT uid, name FROM ninjas").map((n) => [n.uid, n.name]) : []);
  for (const r of rows) {
    if (r.sold_to_uid && names.has(r.sold_to_uid)) r.sold_to = names.get(r.sold_to_uid);
    r.has_file = !!r.has_file;
    r.prints_owed = (owed.get(nameKey(r.name)) || { prints: 0 }).prints;
  }
  return { queued, to_give: toGive, for_sale: forSale, given, sale_days: days };
}

/**
 * One Ninja's prints (for the profile): queued ones keep their place in the whole queue.
 * given = handed out to them; bought = someone else's print they bought; sold = theirs, bought by someone else.
 */
export function printsForNinja(ninja) {
  const mine = (r) => r.ninja_uid === ninja.uid || (!r.ninja_uid && nameKey(r.name) === nameKey(ninja.name));
  const theirs = (r) => r.sold_to && (r.sold_to_uid ? r.sold_to_uid === ninja.uid : nameKey(r.sold_to) === nameKey(ninja.name));
  const { queued, to_give: toGive, for_sale: forSale, given } = listPrints();
  return {
    queued: queued.filter(mine), to_give: toGive.filter(mine), for_sale: forSale.filter(mine),
    given: given.filter((r) => !r.sold_to && mine(r)), bought: given.filter(theirs), sold: given.filter((r) => r.sold_to && mine(r)),
  };
}

/** Checks and tidies what was typed. Returns the columns to save (file only when one was sent). */
function cleanEntry(body, existing, { needsNinja = !existing } = {}) {
  const name = pyStr(body.name).trim().replace(/\s+/g, " ") || (existing && existing.name) || "";
  if (!name && needsNinja) throw new ApiError("Pick the Ninja the print is for.");
  const description = pyStr(body.description).trim();
  const link = cleanLink(body.model_link);
  if (link === null) throw new ApiError("That model link doesn't look like a web address (it should start with https://).");
  const promised = cleanDate(body.promised_date || (existing && existing.promised_date) || todayISO());
  if (!promised) throw new ApiError("The promised date isn't a real date.");

  const entry = { name, description, model_link: link, promised_date: promised };
  if (body.file && body.file.data) {
    const data = String(body.file.data).replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new ApiError("That file could not be read. Try choosing it again.");
    const size = base64Size(data);
    if (size > MAX_FILE_BYTES) {
      throw new ApiError(`That file is ${sizeText(size)}. Files up to ${sizeText(MAX_FILE_BYTES)} can be kept here; ` +
        "for a bigger one, put it in Google Drive (or Tinkercad / Thingiverse) and paste the link instead.");
    }
    Object.assign(entry, {
      file_name: cleanFileName(body.file.name), file_type: pyStr(body.file.type).slice(0, 100),
      file_size: size, file_data: data,
    });
  } else if (body.remove_file) {
    Object.assign(entry, { file_name: "", file_type: "", file_size: 0, file_data: "" });
  }
  const hasFile = entry.file_data !== undefined ? !!entry.file_data : !!(existing && existing.has_file);
  if (!description && !link && !hasFile) throw new ApiError("Say what to print: a short description, a link to the model or a file.");
  return entry;
}

function cleanPrice(value) {
  const price = wholeNumber(value, 1, MAX_SALE_PRICE);
  if (price === null) throw new ApiError(`The price must be a whole number of Ninja Bucks, from 1 to ${MAX_SALE_PRICE}.`);
  return price;
}

const getPrint = (id) => {
  const row = conn.get(`SELECT ${LIST_COLUMNS}, ${HAS_FILE} FROM print_queue WHERE id = ?`, [id]);
  if (!row) throw new ApiError("That print is no longer in the list.", 404);
  return row;
};

// {queued: [in printing order], to_give: [printed, oldest first], for_sale, given: [newest first], sale_days}
route("GET", "/api/prints", () => listPrints());

// Names to pick from when adding a print: every Ninja, with the 3D prints they are owed and have queued.
route("GET", "/api/prints/ninjas", () => {
  const owed = printsOwedByName();
  const queued = new Map();
  for (const r of conn.all("SELECT name FROM print_queue WHERE printed_date IS NULL OR printed_date = ''")) {
    queued.set(nameKey(r.name), (queued.get(nameKey(r.name)) || 0) + 1);
  }
  return conn.all("SELECT uid, name FROM ninjas ORDER BY name COLLATE NOCASE").map((n) => ({
    uid: n.uid, name: n.name,
    prints_owed: (owed.get(nameKey(n.name)) || { prints: 0 }).prints,
    queued: queued.get(nameKey(n.name)) || 0,
  }));
});

// One print's file:{file_name, file_type, file_data (base64)}
route("GET", "/api/prints/:id/file", async ({ params }) => {
  const row = conn.get("SELECT file_name, file_type, file_size, file_data FROM print_queue WHERE id = ?", [params.id]);
  if (!row || !row.file_size) throw new ApiError("That print has no file.", 404);
  const data = row.file_data || await fetchFile(params.id);
  if (!data) throw new ApiError("That file could not be found. It may have just been removed or replaced: refresh and try again.", 404);
  return { file_name: cleanFileName(row.file_name), file_type: row.file_type || "", file_data: data };
});

// Body: {name, description, model_link, promised_date (default today), file: {name, type, data (base64)}}
route("POST", "/api/prints", ({ body }) => {
  const entry = cleanEntry(body, null);
  const ninja = ninjasNamed(conn, entry.name)[0];
  if (ninja) entry.name = ninja.name;
  return { ok: true, id: insertPrint({ ...entry, ninja_uid: ninja ? ninja.uid : null }) };
});

function insertPrint(entry) {
  const cols = Object.keys(entry);
  conn.run(`INSERT INTO print_queue (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, cols.map((c) => entry[c]));
  return conn.get("SELECT max(id) AS id FROM print_queue").id;
}

// Straight to "for sale", without a Ninja or the queue.
// Body: {description, model_link, file, printed_date (default today), price}
route("POST", "/api/prints/for-sale", ({ body }) => {
  requireAdmin("put 3D prints up for sale or change their price");
  const printed = cleanDate(body.printed_date || todayISO());
  if (!printed) throw new ApiError("The printed date isn't a real date.");
  const price = cleanPrice(body.price);
  const entry = cleanEntry({ ...body, name: "", promised_date: printed }, null, { needsNinja: false });
  return { ok: true, price, id: insertPrint({ ...entry, printed_date: printed, sale_price: price, sale_date: todayISO() }) };
});

// Body: same as adding; a file is only replaced when a new one is sent, removed with remove_file.
route("PUT", "/api/prints/:id", ({ params, body }) => {
  const existing = getPrint(params.id);
  const entry = cleanEntry(body, existing);
  if (nameKey(entry.name) !== nameKey(existing.name)) {
    const ninja = ninjasNamed(conn, entry.name)[0];
    entry.ninja_uid = ninja ? ninja.uid : null;
    if (ninja) entry.name = ninja.name;
  }
  if (existing.printed_date && body.printed_date !== undefined) {
    const printed = cleanDate(body.printed_date);
    if (!printed) throw new ApiError("The printed date isn't a real date.");
    entry.printed_date = printed;
  }
  if (existing.given_date && body.given_date !== undefined) {
    const given = cleanDate(body.given_date);
    if (!given) throw new ApiError("The handed out date isn't a real date.");
    entry.given_date = given;
  }
  const cols = Object.keys(entry);
  conn.run(`UPDATE print_queue SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...cols.map((c) => entry[c]), params.id]);
  return { ok: true };
});

// Body: {printed_date (default today)}. It moves to "to hand out"; Rewards owed is not changed.
route("POST", "/api/prints/:id/printed", ({ params, body }) => {
  const print = getPrint(params.id);
  if (print.printed_date) throw new ApiError(`That print was already marked printed on ${print.printed_date}.`);
  const printed = cleanDate(body.printed_date || todayISO());
  if (!printed) throw new ApiError("The printed date isn't a real date.");
  conn.run("UPDATE print_queue SET printed_date = ?, given_date = NULL WHERE id = ?", [printed, params.id]);
  return { ok: true };
});

// Back into the queue (marked printed by mistake). Anything recorded under Rewards given stays there.
route("POST", "/api/prints/:id/unprinted", ({ params }) => {
  const print = getPrint(params.id);
  if (print.sale_price) throw new ApiError("That print is up for sale (or sold). Take it off sale first.");
  conn.run("UPDATE print_queue SET printed_date = NULL, given_date = NULL WHERE id = ?", [params.id]);
  return { ok: true };
});

// Handed out. Body: {given_date (default today), record_given: true to also add 1 x 3D Print to Rewards given}
route("POST", "/api/prints/:id/given", ({ params, body }) => {
  const print = getPrint(params.id);
  if (!print.printed_date) throw new ApiError("That print hasn't been marked printed yet.");
  if (print.given_date) throw new ApiError(`That print was already handed out on ${print.given_date}.`);
  if (print.sale_price) throw new ApiError("That print is up for sale. Take it off sale first, or press Sell.");
  const given = cleanDate(body.given_date || todayISO());
  if (!given) throw new ApiError("The handed out date isn't a real date.");
  let recorded = false;
  conn.transaction(() => {
    conn.run("UPDATE print_queue SET given_date = ? WHERE id = ?", [given, params.id]);
    if (body.record_given) {
      const owed = printsOwedByName().get(nameKey(print.name));
      if (!owed || owed.prints < 1) {
        throw new ApiError(`${print.name} has no 3D prints owed on Rewards owed, so it can't be recorded as given.`);
      }
      conn.run("INSERT INTO receipts (date, name, reward_type, amount, details, entry_type) VALUES (?, ?, ?, ?, ?, ?)",
        [given, owed.name, "3D Print", 1, ("Print queue: " + (print.description || print.file_name || "3D print")).slice(0, 200), "Reward Given"]);
      recorded = true;
    }
  });
  return { ok: true, recorded_given: recorded };
});

// Back to "to hand out" (marked handed out by mistake), or back up for sale if it was sold.
// Anything recorded under Rewards given stays there.
route("POST", "/api/prints/:id/ungiven", ({ params }) => {
  getPrint(params.id);
  conn.run("UPDATE print_queue SET given_date = NULL, sold_to = NULL, sold_to_uid = NULL WHERE id = ?", [params.id]);
  return { ok: true };
});

// ---- For sale. The price is admin only (the shared database checks too: guard_print_sale).

// Body: {price}. Puts a print that waited long enough up for sale, or changes the price of one that is.
route("POST", "/api/prints/:id/sale", ({ params, body }) => {
  requireAdmin("put 3D prints up for sale or change their price");
  const print = getPrint(params.id);
  if (!print.printed_date) throw new ApiError("That print hasn't been marked printed yet.");
  if (print.given_date) throw new ApiError(`That print was already ${print.sold_to ? "sold" : "handed out"} on ${print.given_date}.`);
  const price = cleanPrice(body.price);
  const days = saleDays(), waited = daysBetween(print.printed_date, todayISO());
  if (!print.sale_price && waited < days) {
    throw new ApiError(`That print has waited ${waited} of the ${days} days before it can be sold. Admins can change the number of days in Settings.`);
  }
  conn.run("UPDATE print_queue SET sale_price = ?, sale_date = ? WHERE id = ?", [price, print.sale_date || todayISO(), params.id]);
  return { ok: true, price };
});

// Off sale: back under "to hand out" for the Ninja it was printed for.
route("POST", "/api/prints/:id/unsale", ({ params }) => {
  requireAdmin("take 3D prints off sale");
  const print = getPrint(params.id);
  if (print.given_date) throw new ApiError("That print is not up for sale any more.");
  if (!print.name) throw new ApiError("That print wasn't made for a Ninja, so it has nowhere to go back to. Delete it instead.");
  conn.run("UPDATE print_queue SET sale_price = NULL, sale_date = NULL WHERE id = ?", [params.id]);
  return { ok: true };
});

// Sold to another Ninja. Body: {name, sold_date (default today)}. Rewards owed is not changed for anyone.
route("POST", "/api/prints/:id/sold", ({ params, body }) => {
  const print = getPrint(params.id);
  if (!isForSale(print)) throw new ApiError(print.sold_to ? `That print was already sold to ${print.sold_to}.` : "That print is not up for sale any more.");
  const typed = pyStr(body.name).trim().replace(/\s+/g, " ");
  if (!typed) throw new ApiError("Pick the Ninja who is buying it.");
  const buyer = ninjasNamed(conn, typed)[0];
  if (nameKey(typed) === nameKey(print.name)) {
    throw new ApiError(`It was printed for ${print.name}, so they don't have to buy it. Ask an admin to take it off sale, then press Given.`);
  }
  const sold = cleanDate(body.sold_date || todayISO());
  if (!sold) throw new ApiError("The sold date isn't a real date.");
  conn.run("UPDATE print_queue SET given_date = ?, sold_to = ?, sold_to_uid = ? WHERE id = ?",
    [sold, buyer ? buyer.name : typed, buyer ? buyer.uid : null, params.id]);
  return { ok: true, price: print.sale_price };
});

route("DELETE", "/api/prints/:id", ({ params }) => {
  conn.run("DELETE FROM print_queue WHERE id = ?", [params.id]);
  return { ok: true };
});
