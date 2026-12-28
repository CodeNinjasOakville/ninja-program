// 3D print queue: prints promised to Ninjas, first come first printed, with a link and/or a small file.
import { check, finish } from "./helpers.mjs";
import { openDatabase, closeDatabase, conn } from "../js/core/db.js";
import { handleRequest } from "../js/api/index.js";
import { todayISO } from "../js/lib/util.js";
import {
  MAX_FILE_BYTES, base64Size, cleanDate, cleanFileName, cleanLink, daysBetween, queueOrder, saleDaysFrom, wholeNumber,
} from "../js/lib/print_queue.js";

const call = (method, url, body) => handleRequest(method, url, body);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function fails(promise) { try { await promise; return null; } catch (e) { return e.message; } }

// ---- the rules on their own
check("links get https:// when typed without it", cleanLink("tinkercad.com/things/abc") === "https://tinkercad.com/things/abc");
check("http(s) links are kept", cleanLink(" https://www.thingiverse.com/thing:1 ") === "https://www.thingiverse.com/thing:1");
check("blank link stays blank", cleanLink("  ") === "");
check("links that could run code are refused", cleanLink("javascript:alert(1)") === null && cleanLink("data:text/html,x") === null);
check("words are not a link", cleanLink("a dragon") === null);
check("real dates only", cleanDate("2026-02-28") === "2026-02-28" && cleanDate("2026-02-30") === null && cleanDate("Nov 3") === null);
check("base64 size", base64Size("aGVsbG8=") === 5 && base64Size("") === 0);
check("file names lose folders and odd characters", cleanFileName("C:\\x\\my <dragon>.stl") === "my _dragon_.stl" && cleanFileName("..") === "model");
check("days waited", daysBetween("2026-11-01", "2026-11-14") === 13 && daysBetween("2026-11-20", "2026-11-14") === 0);
check("queue order: oldest promised first, then first added",
  same([{ id: 3, promised_date: "2026-11-02" }, { id: 1, promised_date: "2026-11-05" }, { id: 2, promised_date: "2026-11-02" }]
    .sort(queueOrder).map((r) => r.id), [2, 3, 1]));

// ---- through the app
openDatabase(null);
await call("POST", "/api/active-ninjas/person", { name: "Mia Lee", sessions: [{ day: "Monday", time_slot: "4 PM" }] });
await call("POST", "/api/active-ninjas/person", { name: "Sam Park", sessions: [{ day: "Tuesday", time_slot: "4 PM" }] });
// Mia earned 2 levels (2 prints owed); Sam earned 1.
await call("POST", "/api/belts", { name: "Mia Lee", old_belt: "White", new_belt: "Orange" });
await call("POST", "/api/belts", { name: "Sam Park", old_belt: "White", new_belt: "Yellow" });
const printsOwed = async (name) => {
  const row = (await call("GET", "/api/rewards/summary")).rows.find((r) => r.name === name);
  return row ? row.prints_remaining : 0;
};
check("starting prints owed", (await printsOwed("Mia Lee")) === 2 && (await printsOwed("Sam Park")) === 1);

const stl = Buffer.from("solid dragon\nendsolid dragon\n").toString("base64");
const a = await call("POST", "/api/prints", { name: "mia lee", description: "Dragon keychain", model_link: "tinkercad.com/things/dragon",
  promised_date: "2026-11-05", file: { name: "dragon.stl", type: "model/stl", data: stl } });
const b = await call("POST", "/api/prints", { name: "Sam Park", description: "Rocket", promised_date: "2026-11-02" });
const c = await call("POST", "/api/prints", { name: "Mia Lee", model_link: "https://www.thingiverse.com/thing:42" }); // date = today
check("adding returns the new id", a.ok && b.id > a.id && c.id > b.id, [a, b, c]);
const row = conn.get("SELECT * FROM print_queue WHERE id = ?", [a.id]);
check("a print is linked to its Ninja and uses the Ninja's name", row.ninja_uid && row.name === "Mia Lee", row);
check("promised date defaults to today", conn.get("SELECT promised_date FROM print_queue WHERE id = ?", [c.id]).promised_date === todayISO());

check("a Ninja is required", /Ninja/.test(await fails(call("POST", "/api/prints", { description: "x" }))));
check("something to print is required", /what to print/.test(await fails(call("POST", "/api/prints", { name: "Mia Lee" }))));
check("bad links are refused", /web address/.test(await fails(call("POST", "/api/prints", { name: "Mia Lee", model_link: "javascript:alert(1)" }))));
check("bad dates are refused", /real date/.test(await fails(call("POST", "/api/prints", { name: "Mia Lee", description: "x", promised_date: "2026-13-01" }))));
const big = Buffer.alloc(MAX_FILE_BYTES + 1).toString("base64");
check("files that are too big are refused, pointing at links",
  /paste the link/.test(await fails(call("POST", "/api/prints", { name: "Mia Lee", description: "x", file: { name: "big.stl", data: big } }))));

let list = await call("GET", "/api/prints");
check("queue is oldest promised first", same(list.queued.map((p) => p.id), [b.id, a.id, c.id]), list.queued);
check("positions count from 1 (up next)", same(list.queued.map((p) => p.position), [1, 2, 3]));
check("lists say a file is there without loading it",
  list.queued[1].has_file === true && list.queued[1].file_data === undefined && list.queued[1].file_size === 29 && list.queued[0].has_file === false, list.queued[1]);
check("lists show the prints owed on Rewards owed", list.queued[1].prints_owed === 2 && list.queued[0].prints_owed === 1);
check("days waited are counted", list.queued[0].waiting_days === daysBetween("2026-11-02", todayISO()));

const file = await call("GET", `/api/prints/${a.id}/file`);
check("the file comes back as saved", file.file_name === "dragon.stl" && Buffer.from(file.file_data, "base64").toString() === "solid dragon\nendsolid dragon\n");
check("no file -> clear error", /no file/.test(await fails(call("GET", `/api/prints/${b.id}/file`))));

// Editing: change the date and the description; the file stays unless replaced or removed.
await call("PUT", `/api/prints/${a.id}`, { name: "Mia Lee", description: "Dragon keychain (red)", model_link: "tinkercad.com/things/dragon", promised_date: "2026-11-01" });
list = await call("GET", "/api/prints");
check("an earlier promised date moves a print up the queue", same(list.queued.map((p) => p.id), [a.id, b.id, c.id]));
check("editing keeps the file", list.queued[0].has_file && list.queued[0].description === "Dragon keychain (red)");
await call("PUT", `/api/prints/${c.id}`, { model_link: "https://www.thingiverse.com/thing:43" });
check("editing without a date keeps the promised date",
  conn.get("SELECT promised_date, model_link FROM print_queue WHERE id = ?", [c.id]).model_link.endsWith("thing:43") &&
  conn.get("SELECT promised_date FROM print_queue WHERE id = ?", [c.id]).promised_date === todayISO());
check("removing the only thing to print is refused",
  /what to print/.test(await fails(call("PUT", `/api/prints/${c.id}`, { model_link: "" }))));

// Printing the top one: it leaves the queue for "to hand out", the next is up, and Rewards owed is untouched.
await call("POST", `/api/prints/${a.id}/printed`, { printed_date: "2026-11-10" });
list = await call("GET", "/api/prints");
check("printed leaves the queue and the next one is up", list.queued[0].id === b.id && list.queued[0].position === 1, list.queued);
check("printed waits under 'to hand out' with its printed date",
  list.to_give.length === 1 && list.to_give[0].printed_date === "2026-11-10" && list.given.length === 0, list);
check("just marking printed does not change prints owed", (await printsOwed("Mia Lee")) === 2);
check("can't be printed twice", /already marked printed/.test(await fails(call("POST", `/api/prints/${a.id}/printed`, {}))));
check("can't be handed out before it is printed", /hasn't been marked printed/.test(await fails(call("POST", `/api/prints/${c.id}/given`, {}))));

// Handing it out (without recording) moves it to "handed out"; undo puts it back.
const quiet = await call("POST", `/api/prints/${a.id}/given`, { given_date: "2026-11-12" });
list = await call("GET", "/api/prints");
check("handed out moves to the handed out list", list.to_give.length === 0 && list.given.length === 1 && list.given[0].given_date === "2026-11-12", list);
check("handing out without record_given leaves prints owed alone", !quiet.recorded_given && (await printsOwed("Mia Lee")) === 2);
check("can't be handed out twice", /already handed out/.test(await fails(call("POST", `/api/prints/${a.id}/given`, {}))));
await call("POST", `/api/prints/${a.id}/ungiven`);
list = await call("GET", "/api/prints");
check("not given yet puts it back under 'to hand out'", list.to_give.length === 1 && list.to_give[0].id === a.id && list.given.length === 0);

// Handing out with record_given adds one 3D Print to Rewards given.
await call("POST", `/api/prints/${b.id}/printed`, {});
const given = await call("POST", `/api/prints/${b.id}/given`, { record_given: true });
check("record_given takes one print off what is owed", given.recorded_given && (await printsOwed("Sam Park")) === 0);
const receipt = conn.get("SELECT * FROM receipts WHERE reward_type = '3D Print' AND name = 'Sam Park'");
check("it is an ordinary Rewards given row", receipt && receipt.amount === 1 && receipt.entry_type === "Reward Given" && /Rocket/.test(receipt.details), receipt);
const sam2 = await call("POST", "/api/prints", { name: "Sam Park", description: "Another rocket", promised_date: "2026-11-03" });
await call("POST", `/api/prints/${sam2.id}/printed`, {});
check("record_given is refused when nothing is owed, and nothing changes",
  /no 3D prints owed/.test(await fails(call("POST", `/api/prints/${sam2.id}/given`, { record_given: true }))) &&
  !conn.get("SELECT given_date FROM print_queue WHERE id = ?", [sam2.id]).given_date);

// Undo and delete.
await call("POST", `/api/prints/${a.id}/unprinted`);
list = await call("GET", "/api/prints");
check("unprinted goes back into the queue in date order", list.queued[0].id === a.id && !list.queued[0].printed_date && list.to_give.every((p) => p.id !== a.id));
await call("DELETE", `/api/prints/${sam2.id}`);
check("delete removes it", !conn.get("SELECT id FROM print_queue WHERE id = ?", [sam2.id]));

// The Ninja profile shows their prints, with their place in the whole queue.
const mia = await call("GET", "/api/ninjas/" + conn.get("SELECT uid FROM ninjas WHERE name = 'Mia Lee'").uid);
check("profile lists the Ninja's queued prints in queue order with positions",
  same(mia.prints.queued.map((p) => [p.id, p.position]), [[a.id, 1], [c.id, 2]]), mia.prints);
const sam = await call("GET", "/api/ninjas/" + conn.get("SELECT uid FROM ninjas WHERE name = 'Sam Park'").uid);
check("profile lists handed out ones too", sam.prints.queued.length === 0 && sam.prints.to_give.length === 0 &&
  sam.prints.given.length === 1 && sam.prints.given[0].id === b.id, sam.prints);

// Renaming the Ninja renames their prints.
const uid = conn.get("SELECT uid FROM ninjas WHERE name = 'Mia Lee'").uid;
const classes = conn.all("SELECT id, day, time_slot FROM active_ninjas WHERE ninja_uid = ?", [uid]);
await call("POST", "/api/active-ninjas/person", { uid, name: "Mia Lee-Wong", original_name: "Mia Lee", sessions: classes });
check("prints follow a renamed Ninja",
  conn.all("SELECT DISTINCT name FROM print_queue WHERE ninja_uid = ?", [uid]).map((r) => r.name).join() === "Mia Lee-Wong");

// ---- Prints nobody collected, for sale to other Ninjas
check("whole numbers only for days and prices", wholeNumber("12", 1, 365) === 12 && wholeNumber("0", 1, 365) === null &&
  wholeNumber("1.5", 1, 365) === null && wholeNumber("", 1, 365) === null && wholeNumber(-3, 1, 365) === null);
check("30 days unless the setting says otherwise", saleDaysFrom(null) === 30 && saleDaysFrom(["45"]) === 45 && saleDaysFrom(["x"]) === 30);

const ago = (n) => { const [y, m, d] = todayISO().split("-").map(Number); return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10); };
const receipts = () => conn.get("SELECT COUNT(*) AS n FROM receipts").n;
const printed = async (description, days) => {
  const { id } = await call("POST", "/api/prints", { name: "Mia Lee-Wong", description, promised_date: ago(days) });
  await call("POST", `/api/prints/${id}/printed`, { printed_date: ago(days) });
  return id;
};
const old = await printed("Old owl", 30), fresh = await printed("Fresh fox", 29);
const waiting = await call("POST", "/api/prints", { name: "Mia Lee-Wong", description: "Not printed" });
const sellable = async () => (await call("GET", "/api/prints")).to_give.filter((p) => p.can_sell).map((p) => p.id);
check("can be sold from day 30, not day 29", same(await sellable(), [old]), await sellable());
check("too early, not printed or a bad price is refused",
  /waited 29 of the 30 days/.test(await fails(call("POST", `/api/prints/${fresh}/sale`, { price: 5 }))) &&
  /hasn't been marked printed/.test(await fails(call("POST", `/api/prints/${waiting.id}/sale`, { price: 5 }))) &&
  /whole number/.test(await fails(call("POST", `/api/prints/${old}/sale`, { price: "" }))) &&
  /whole number/.test(await fails(call("POST", `/api/prints/${old}/sale`, { price: 2.5 }))));
check("the number of days must make sense", /1 to 365/.test(await fails(call("PUT", "/api/settings/print_sale_days", { values: ["0"] }))) &&
  /1 to 365/.test(await fails(call("PUT", "/api/settings/print_sale_days", { values: [] }))));
await call("PUT", "/api/settings/print_sale_days", { values: ["10"] });
check("changing the days in Settings changes what can be sold", same(await sellable(), [old, fresh]), await sellable());
await call("PUT", "/api/settings/print_sale_days", { values: ["30"] });

const before = { receipts: receipts(), owed: await printsOwed("Mia Lee-Wong") };
check("only a print that is for sale can be sold", /not up for sale/.test(await fails(call("POST", `/api/prints/${old}/sold`, { name: "Sam Park" }))));
await call("POST", `/api/prints/${old}/sale`, { price: "8" });
list = await call("GET", "/api/prints");
check("it moves from 'to hand out' to 'for sale' with its price",
  list.to_give.every((p) => p.id !== old) && list.for_sale.length === 1 && list.for_sale[0].id === old && list.for_sale[0].sale_price === 8, list);
await call("POST", `/api/prints/${old}/sale`, { price: 6 });
check("the price can be changed", (await call("GET", "/api/prints")).for_sale[0].sale_price === 6);
check("while for sale it can't be handed out or go back to the queue",
  /Take it off sale/.test(await fails(call("POST", `/api/prints/${old}/given`, {}))) && /Take it off sale/.test(await fails(call("POST", `/api/prints/${old}/unprinted`))));
await call("POST", `/api/prints/${old}/unsale`);
list = await call("GET", "/api/prints");
check("off sale goes back to 'to hand out'", list.for_sale.length === 0 && list.to_give.some((p) => p.id === old && p.can_sell && !p.sale_price));

await call("POST", `/api/prints/${old}/sale`, { price: 7 });
check("a buyer is needed, and not the Ninja it was printed for",
  /Pick the Ninja/.test(await fails(call("POST", `/api/prints/${old}/sold`, { name: " " }))) &&
  /printed for Mia Lee-Wong/.test(await fails(call("POST", `/api/prints/${old}/sold`, { name: "mia lee-wong" }))));
await call("POST", `/api/prints/${old}/sold`, { name: "sam park" });
list = await call("GET", "/api/prints");
const soldRow = list.given.find((p) => p.id === old);
check("sold moves to 'handed out' with the buyer and price",
  list.for_sale.length === 0 && soldRow && soldRow.sold_to === "Sam Park" && soldRow.sale_price === 7 && soldRow.given_date === todayISO(), soldRow);
check("selling changes nobody's rewards", receipts() === before.receipts && (await printsOwed("Mia Lee-Wong")) === before.owed);
check("can't be sold twice", /already sold to Sam Park/.test(await fails(call("POST", `/api/prints/${old}/sold`, { name: "Sam Park" }))));
const profile = async (name) => (await call("GET", "/api/ninjas/" + conn.get("SELECT uid FROM ninjas WHERE name = ?", [name]).uid)).prints;
const buyer = await profile("Sam Park"), first = await profile("Mia Lee-Wong");
check("both profiles say what happened", same(buyer.bought.map((p) => p.id), [old]) && buyer.given.every((p) => p.id !== old) &&
  same(first.sold.map((p) => p.id), [old]) && first.given.every((p) => p.id !== old), { buyer, first });
conn.run("UPDATE ninjas SET name = 'Sam Parker' WHERE name = 'Sam Park'");
check("the buyer's name follows a rename", (await call("GET", "/api/prints")).given.find((p) => p.id === old).sold_to === "Sam Parker");
await call("POST", `/api/prints/${old}/ungiven`);
list = await call("GET", "/api/prints");
check("undoing a sale puts it back up for sale at the same price", list.for_sale.length === 1 && list.for_sale[0].sale_price === 7 && !list.for_sale[0].sold_to, list.for_sale);

// ---- Added straight to "for sale": no Ninja, no queue, no waiting time
const owedBefore = (await call("GET", "/api/prints/ninjas")).map((n) => [n.name, n.prints_owed]);
check("one added for sale needs a price and something to sell",
  /whole number/.test(await fails(call("POST", "/api/prints/for-sale", { description: "Star" }))) &&
  /Say what to print/.test(await fails(call("POST", "/api/prints/for-sale", { price: 5 }))));
const star = await call("POST", "/api/prints/for-sale", { description: "Star", price: "12" });
const findStar = async (view) => (await call("GET", "/api/prints"))[view].find((p) => p.id === star.id);
let starRow = await findStar("for_sale");
check("it is for sale right away, for nobody in particular", starRow && starRow.name === "" && !starRow.ninja_uid && starRow.sale_price === 12 && starRow.printed_date === todayISO(), starRow);
await call("POST", `/api/prints/${star.id}/sale`, { price: 5 });
await call("POST", `/api/prints/${star.id}/sale`, { price: 3 });
check("its price can be lowered again and again", (await findStar("for_sale")).sale_price === 3);
await call("PUT", `/api/prints/${star.id}`, { name: "", description: "Gold star" });
starRow = await findStar("for_sale");
check("it can be edited without a Ninja, keeping its price", starRow.description === "Gold star" && starRow.sale_price === 3 && starRow.name === "", starRow);
check("it can't go back to a Ninja it doesn't have", /Delete it instead/.test(await fails(call("POST", `/api/prints/${star.id}/unsale`))));
await call("POST", `/api/prints/${star.id}/sold`, { name: "Mia Lee-Wong" });
check("it is sold like any other", (await findStar("given")).sold_to === "Mia Lee-Wong" && (await profile("Mia Lee-Wong")).bought.some((p) => p.id === star.id));
check("no Ninja is made up for it and nobody's rewards change", !conn.get("SELECT uid FROM ninjas WHERE trim(name) = ''") &&
  same((await call("GET", "/api/prints/ninjas")).map((n) => [n.name, n.prints_owed]), owedBefore));
check("a print for the queue still needs a Ninja", /Pick the Ninja/.test(await fails(call("POST", "/api/prints", { description: "x" }))));

closeDatabase();
finish("print queue");
