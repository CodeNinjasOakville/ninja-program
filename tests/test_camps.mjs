// Camps: reading the camp schedule (.xlsx and .csv), comparing it with what is here, and the emails
// with each child's Tinkercad login. The names are made up; the layout copies the center's workbook.
import zlib from "node:zlib";
import { check, finish } from "./helpers.mjs";
import { openDatabase, conn } from "../js/core/db.js";
import { handleRequest } from "../js/api/index.js";
import { readXlsx } from "../js/lib/xlsx_read.js";
import { campDatesLabel, campEmail, campFamilies, groupCamps, parentName, parseCampDates, parseCampSheets, similarNames, tidyTime, usesTinkercad } from "../js/lib/camps.js";
import { TEMPLATES, isCampTemplate, isTinkercadTemplate } from "../js/lib/parent_email.js";
import { MAX_MATERIAL_BYTES } from "../js/lib/camp_materials.js";
import { campDays, generateCampRosterPdf } from "../js/pdf/camp_roster.js";

const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), got);
const today = new Date(2026, 11, 30);

// ---- dates, times, names
const dates = (t, o) => { const d = parseCampDates(t, { today, ...o }); return d && `${d.start} ${d.end}`; };
same("no year typed: the nearest one", dates(" 21-December to 24-December"), "2026-12-21 2026-12-24");
same("days before the month", dates("28-31 December 2026"), "2026-12-28 2026-12-31");
same("month first", dates("July 6 - 10, 2027"), "2027-07-06 2027-07-10");
same("over New Year", dates("Dec 28 - Jan 1"), "2026-12-28 2027-01-01");
same("over New Year, year at the end", dates("28 December to 1 January 2027"), "2026-12-28 2027-01-01");
same("over New Year, both years", dates("Dec 28, 2026 - Jan 1, 2027"), "2026-12-28 2027-01-01");
same("an Excel date", dates("46384"), "2026-12-28 2026-12-28");
same("no date", dates("In Centre"), null);
same("times", [tidyTime("9:00am to 12pm"), tidyTime("12:30pm to 3:30pm"), tidyTime("TBD")], ["9:00 AM - 12:00 PM", "12:30 PM - 3:30 PM", "TBD"]);
same("dates as shown", [campDatesLabel("2026-12-21", "2026-12-24"), campDatesLabel("2026-12-28", "2027-01-01")], ["Dec 21 - 24, 2026", "Dec 28, 2026 - Jan 1, 2027"]);
same("Last, First is turned round", [parentName("Park, Dana", "Al Reed"), parentName("REED, SAM", "Al Reed"), parentName(" Chris\tStone", "Bo Stone")], ["Dana Park", "Sam Reed", "Chris Stone"]);
same("a comma typed for a space is not", parentName("Moe, Hammond", "Al Hammond"), "Moe Hammond");
check("spelled two ways, not brothers", similarNames("Basil Reed", "Basel Reed") && !similarNames("Malik Reed", "Karim Reed") && !similarNames("Ana Reed", "Ava Reed"));

// ---- a workbook like the center's
const head = (date, time, child, phone) => [[], [], ["Date of Camp:", "", date], ["Virtual or In Centre:", "", "In Centre", "", "Time:", time], [],
  ["#", "Name of Camp", child, "Parents Name", "Age", "Email Address", phone, "Comments"]];
const AM = [...head("28-31 December 2026", "9:00am to 12pm", "Ninja Name", "Phone Number"),
  ["1", "JR Lego", "Basil Reed", "Reed, Sam", "5", "sam@example.com", "4165550101", "12/28/2026 09:00 AM", "2026-11-30"],
  ["2", "JR Lego", "Kay Stone", "Chris\tStone", "6", "\tChris@Example.com", "\t4165550102", "Nut allergy"],
  ["3"], ["4"], [], ["", "", "2"]];
const PM = [...head("28-31 December 2026", "12:30pm to 3:30pm", "Name of Ninja", "Telephone Numbrer"),
  ["1", "3D Printing", "Basel Reed", "Reed, Sam", "5", "sam@example.com", "4165550101"],
  ["2", "3D Printing", "Mia Park", "Park, Dana", "9", "dana@example.com", "4165550103"],
  ["3", "3D Printing", "Leo Park", "Dana Park", "11", "dana@example.com", "416-555-0103"],
  ["4", "3D Printing", "No Mail", "", "", "", ""], ["5", "", "Lost Kid"]];
const SENSEI = [[], ["", "Week", "Name of Camp", "Sensei"], ["", "28-December-AM", "JR Lego", "Someone"]];

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
function zip(files) {
  const parts = [], central = [];
  let at = 0;
  for (const [name, content] of files) {
    const n = Buffer.from(name), data = zlib.deflateRawSync(Buffer.from(content));
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(data.length, 20); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(at, 42);
    parts.push(local, n, data); central.push(dir, n); at += 30 + n.length + data.length;
  }
  const c = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(c.length, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, c, end]));
}
function xlsx(sheets) {
  const strings = [];
  const cell = (v, r, c) => {
    const ref = `r="${String.fromCharCode(65 + c)}${r + 1}"`;
    if (v === "") return `<c ${ref} s="1"/>`;
    if (/^\d+$/.test(v)) return `<c ${ref}><v>${v.length === 10 ? Number(v) / 1e9 + "E9" : v}</v></c>`;
    strings.push(v); return `<c ${ref} t="s"><v>${strings.length - 1}</v></c>`;
  };
  // Empty rows are left out of the file, as Excel does.
  const xml = sheets.map(([, rows]) => `<worksheet><sheetData>${rows.map((row, r) => (row.length ? `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join("")}</row>` : "")).join("")}</sheetData></worksheet>`);
  return zip([
    ["xl/workbook.xml", `<workbook><sheets>${sheets.map(([name, , state], i) => `<sheet name="${esc(name)}" sheetId="${i + 1}"${state ? ` state="${state}"` : ""} r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`],
    ["xl/sharedStrings.xml", `<sst>${strings.map((s) => `<si><r><t>${esc(s.slice(0, 1))}</t></r><r><t xml:space="preserve">${esc(s.slice(1))}</t></r></si>`).join("")}</sst>`],
    ...xml.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, x]),
  ]);
}
const book = [["Sensei Schedule", SENSEI], ["28-Dec AM", AM], ["28-Dec - PM", PM], ["Old", AM, "hidden"]];
const bytes = xlsx(book);
const read = await readXlsx(bytes);
same("sheets read in order, hidden ones left out", read.map((s) => s.name), ["Sensei Schedule", "28-Dec AM", "28-Dec - PM"]);
check("cells land in their column and row", read[1].rows[6][2] === "Basil Reed" && read[1].rows[2][2] === "28-31 December 2026", read[1].rows);
check("a long number is written out", read[1].rows[6][6] === "4165550101", read[1].rows[6]);

const parsed = parseCampSheets(read, { today });
same("only the roster sheets are used", parsed.sheets, ["28-Dec AM", "28-Dec - PM"]);
same("a sign-up", parsed.signups[0], { start_date: "2026-12-28", end_date: "2026-12-31", time_slot: "9:00 AM - 12:00 PM", name: "Basil Reed", camp: "JR Lego", parent_name: "Sam Reed", age: "5", email: "sam@example.com", phone: "4165550101", comments: "" });
check("tabs tidied, real comments kept", parsed.signups[1].email === "chris@example.com" && parsed.signups[1].phone === "4165550102" && parsed.signups[1].comments === "Nut allergy", parsed.signups[1]);
check("other headings, and rows with only a number skipped", parsed.signups.length === 6 && parsed.signups[3].phone === "4165550103", parsed.signups);
check("warns about one child spelled two ways, and a row with no camp", parsed.warnings.length === 2 && parsed.warnings.some((w) => /Basil Reed/.test(w) && /Basel Reed/.test(w)) && parsed.warnings.some((w) => /Lost Kid/.test(w)), parsed.warnings);

// ---- import: review, then apply
openDatabase();
const upload = (rows, name = "camps.xlsx") => { const b = new Blob([rows]); return { name, arrayBuffer: () => b.arrayBuffer() }; };
const post = (path, body, file) => handleRequest("POST", path, body, file);
const fails = async (p) => { try { await p; return ""; } catch (e) { return e.message; } };
const first = await post("/api/camps/import", undefined, upload(bytes));
check("the first import is all new, and saves nothing yet", first.add.length === 6 && !first.update.length && !first.missing.length && !conn.all("SELECT * FROM camp_signups").length, first);
await post("/api/camps/import/confirm", { add: first.add });
let camps = await handleRequest("GET", "/api/camps");
same("camps in date and time order", camps.map((c) => `${c.camp} ${c.time_slot} ${c.kids.length}`), ["JR Lego 9:00 AM - 12:00 PM 2", "3D Printing 12:30 PM - 3:30 PM 4"]);
const printing = () => camps.find((c) => c.camp === "3D Printing");
await handleRequest("PUT", "/api/camps/class-code", { uids: printing().kids.map((k) => k.uid), class_code: " ABC-123 " });
const mia = printing().kids.find((k) => k.name === "Mia Park"), leo = printing().kids.find((k) => k.name === "Leo Park");
await handleRequest("PUT", "/api/camps/nickname", { uid: mia.uid, nickname: "miap" });
await post("/api/camps/email-sent", { uids: [mia.uid] });
const again = await post("/api/camps/import", undefined, upload(bytes));
check("the same file again changes nothing", again.same === 6 && !again.add.length && !again.update.length && !again.missing.length, again);

// The file changed: Mia's email and age (blank), Basel's spelling, Leo gone, a new child.
const PM2 = PM.map((r) => r.slice());
PM2[6][2] = "Basil Reed"; PM2[7][5] = "newdana@example.com"; PM2[7][4] = ""; PM2[8] = ["3", "3D Printing", "New Kid", "Pat Kid", "8", "pat@example.com", "4165550109"];
const second = await post("/api/camps/import", undefined, upload(xlsx([["28-Dec PM", PM2]])));
same("changes: a corrected spelling and email; a blank cell is not a change", second.update.map((u) => u.changes.map((c) => `${c.field}:${c.from}>${c.to}`).join()).sort(), ["email:dana@example.com>newdana@example.com", "name:Basel Reed>Basil Reed"]);
check("new and missing; the morning isn't in this file, so nobody there is missing", second.add.length === 1 && second.missing.length === 1 && second.missing[0].name === "Leo Park", second);
const done = await post("/api/camps/import/confirm", { add: second.add, remove: [leo.uid], update: second.update.map((u) => ({ uid: u.uid, fields: { ...Object.fromEntries(u.changes.map((c) => [c.field, c.to])), nickname: "hacked" } })) });
same("applied", done, { ok: true, added: 1, updated: 2, removed: 1 });
camps = await handleRequest("GET", "/api/camps");
const mia2 = printing().kids.find((k) => k.uid === mia.uid);
check("class code, nickname and email date are kept", mia2.email === "newdana@example.com" && mia2.age === "9" && mia2.nickname === "miap" && mia2.class_code === "ABC-123" && !!mia2.email_sent, mia2);
check("a child who joins gets the camp's class code", printing().kids.find((k) => k.name === "New Kid").class_code === "ABC-123");
const moved = printing().kids.find((k) => k.name === "New Kid");
await post("/api/camps/import/confirm", { update: [{ uid: moved.uid, fields: { camp: "Robotics" } }] });
check("a child who changes camp doesn't keep the old camp's code", conn.get("SELECT class_code FROM camp_signups WHERE uid = ?", [moved.uid]).class_code === "");
await post("/api/camps/remove", { uids: [moved.uid] });
check("remove", !conn.get("SELECT uid FROM camp_signups WHERE uid = ?", [moved.uid]));

// ---- files that don't fit
const csv = (rows) => rows.map((r) => r.map((c) => `"${c}"`).join(",")).join("\r\n");
const fromCsv = await post("/api/camps/import", undefined, upload(csv(AM), "28-Dec AM.csv"));
check("one sheet saved as .csv works too", fromCsv.total === 2 && fromCsv.same === 2, fromCsv);
check("a file with no camps says what is needed", /Name of Camp/.test(await fails(post("/api/camps/import", undefined, upload("Name,Day\nMia,Monday", "x.csv")))));
check("an old .xls says how to save it", /xlsx/.test(await fails(post("/api/camps/import", undefined, upload(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))))));
check("a damaged file says so", /could not be read/.test(await fails(post("/api/camps/import", undefined, upload(bytes.slice(0, 400))))));

// ---- the email
const template = TEMPLATES.find((t) => t.id === "camp");
const kid = (name, nickname, email = "dana@example.com") => ({ uid: name, name, nickname, camp: "3D Printing", start_date: "2026-12-28", end_date: "2026-12-31", time_slot: "12:30 PM - 3:30 PM", parent_name: "Dana Park", email, class_code: "ABC-123" });
const [group] = groupCamps([kid("Mia Park", "miap"), kid("Leo Park", "leop"), kid("Al Reed", "", "sam@example.com")]);
const families = campFamilies(group);
check("brothers and sisters share one email", families.length === 2 && families.some((f) => f.kids.length === 2), families);
const parks = campEmail(group, families.find((f) => f.kids.length === 2), { ...template, blanks: { "last day": "Wednesday, March 31" } });
check("everything is filled in", !parks.missing.length && !/[{}\[\]]/.test(parks.subject + parks.body), parks);
check("each child has their own nickname", /leop \(for Leo\) and miap \(for Mia\)/.test(parks.body) && /ABC-123/.test(parks.body) && /3D Printing camp, Leo and Mia learned/.test(parks.body) && /^Hi Dana,/.test(parks.body), parks.body);
same("what is missing is listed", campEmail({ ...group, class_code: "" }, families.find((f) => f.kids.length === 1), template).missing, ["the class code", "Al's nickname", "last day"]);
check("no other family's nickname is in an email", !/miap|leop/.test(campEmail(group, families.find((f) => f.kids.length === 1), template).body));
check("another template works too", campEmail(group, families[0], { subject: "{camp}", body: "{day}{time}" }).body === "Dec 28 - 31, 202612:30 PM - 3:30 PM");

// ---- camps that don't use Tinkercad, and the files and links email
same("a guess until someone picks", ["3D Printing", "Intro to 3D Design", "Tinkercad Fun", "JR Lego", "Robotics", "3D Movie Making"].map((c) => usesTinkercad(c, {})), [true, true, true, false, false, false]);
check("a camp with a class code already uses it", usesTinkercad("Robotics", {}, [{ camp: "robotics", class_code: "ABC" }]));
const tink = async () => (await handleRequest("GET", "/api/camps")).map((c) => `${c.camp}:${c.tinkercad}`).join();
same("on the page", await tink(), "JR Lego:false,3D Printing:true");
await handleRequest("PUT", "/api/camps/tinkercad", { camp: " 3d printing", uses: false });
await handleRequest("PUT", "/api/camps/tinkercad", { camp: "JR Lego", uses: true });
same("what an admin picks wins, even with a class code", await tink(), "JR Lego:true,3D Printing:false");
check("the class code is kept", (await handleRequest("GET", "/api/camps")).find((c) => c.camp === "3D Printing").class_code === "ABC-123");
const files = TEMPLATES.find((t) => t.id === "camp-files");
same("which templates go where", [isCampTemplate(files), isTinkercadTemplate(files), isTinkercadTemplate(template), isCampTemplate(TEMPLATES.find((t) => t.id === "general")), isCampTemplate({ id: "mine", subject: "{ Camp } news", body: "" })], [true, false, true, false, true]);
const al = families.find((f) => f.kids.length === 1);
same("files and links needs no Tinkercad details", campEmail({ ...group, class_code: "" }, al, files).missing, ["what you are sharing", "link"]);
const shared = campEmail(group, al, { ...files, blanks: { "what you are sharing": "photos", link: "https://padlet.com/x/y?a=1&b={day}" } });
check("the link goes in exactly as pasted", !shared.missing.length && shared.body.includes("\n\nhttps://padlet.com/x/y?a=1&b=") && /sharing photos from Al's camp/.test(shared.body), shared);

// ---- materials: kept by the camp's name
const materials = async () => handleRequest("GET", "/api/camps/materials");
const of = (list, camp) => list.find((c) => c.camp.toLowerCase() === camp.toLowerCase());
const add = (body) => post("/api/camps/materials", { camp: "3D Printing", ...body });
const b64 = (s) => Buffer.from(s).toString("base64");
check("camps with sign-ups are listed before anything is added", of(await materials(), "3D Printing").scheduled && !of(await materials(), "3D Printing").materials.length);
const slides = await add({ day: "2", file: { name: "Day 2 slides.pdf", type: "application/pdf", data: b64("slides") } });
same("no title: the file's name", slides.name, "Day 2 slides");
await add({ camp: " 3d  printing ", name: "Supplies", notes: "PLA\nScrapers" });
await add({ day: "1", name: "Starter", link: "tinkercad.com/things/abc" });
await add({ camp: "Robotics", name: "Plan", notes: "Later" });
const list = await materials();
same("grouped by camp however it is typed, whole camp first, then by day", of(list, "3D Printing").materials.map((m) => m.name), ["Supplies", "Starter", "Day 2 slides"]);
check("a camp with no sign-ups is listed too", of(list, "Robotics") && !of(list, "Robotics").scheduled);
check("lists don't carry the file", !list.some((c) => c.materials.some((m) => "file_data" in m)));
same("a link gets https://", of(list, "3D Printing").materials[1].link, "https://tinkercad.com/things/abc");
same("the file comes back", await handleRequest("GET", `/api/camps/materials/${slides.uid}/file`), { file_name: "Day 2 slides.pdf", file_type: "application/pdf", file_data: b64("slides") });
await handleRequest("PUT", `/api/camps/materials/${slides.uid}`, { camp: "3D Printing", name: "Slides", day: "3" });
const edited = of(await materials(), "3D Printing").materials.find((m) => m.uid === slides.uid);
check("editing keeps the file", edited.name === "Slides" && edited.day === "3" && edited.file_size === 6, edited);
check("the only thing in it can't be taken away", /file, a link or some notes/.test(await fails(handleRequest("PUT", `/api/camps/materials/${slides.uid}`, { camp: "3D Printing", name: "Slides", remove_file: true }))));
check("refused: no camp, nothing in it, a script link, a bad day, an empty file", /which camp/.test(await fails(add({ camp: "", notes: "x" }))) && /file, a link/.test(await fails(add({ name: "x" }))) &&
  /web address/.test(await fails(add({ link: "javascript:alert(1)" }))) && /day/.test(await fails(add({ notes: "x", day: "99" }))) && /empty/.test(await fails(add({ file: { name: "x.pdf", data: "" } }))));
check("a file that is too big says to use a link", /Google Drive/.test(await fails(add({ file: { name: "x.pdf", data: Buffer.alloc(MAX_MATERIAL_BYTES + 1).toString("base64") } }))));
await post("/api/camps/remove", { uids: printing().kids.map((k) => k.uid) });
check("removing a camp keeps its materials", of(await materials(), "3D Printing").materials.length === 3);
await handleRequest("DELETE", `/api/camps/materials/${slides.uid}`);
check("delete", of(await materials(), "3D Printing").materials.length === 2);

// ---- the printable roster
const labels = (a, b) => campDays(a, b).map((d) => `${d.label} ${d.date}`).join();
same("a box for each day, weekends left out", [labels("2026-12-31", "2027-01-04"), labels("2026-12-26", "2026-12-27"), labels("", "")], ["Thu 12/31,Fri 1/1,Mon 1/4", "Sat 12/26,Sun 12/27", ""]);
camps = await handleRequest("GET", "/api/camps");
const roster = await post("/api/camps/roster", { keys: [camps[0].key] });
const sheet = await globalThis.PDFLib.PDFDocument.load(roster.bytes);
check("one camp, one page", sheet.getPageCount() === 1 && roster.count === camps[0].kids.length && /^Roster - .*\.pdf$/.test(roster.filename), roster.filename);
const many = { ...group, kids: Array.from({ length: 40 }, (_, i) => ({ ...kid(`Kid ${i} 李`, "n"), age: "9", phone: "4165550100", comments: "Allergic to peanuts. ".repeat(20) + "x".repeat(300) })) };
const long = await generateCampRosterPdf([many, group]);
check("a long roster runs onto more pages, whatever is typed in it", long.pages > 2 && long.count === 43, long.pages);
check("a roster without Tinkercad", (await generateCampRosterPdf([{ ...group, tinkercad: false }])).pages === 1);
check("a camp that is gone says so", /refresh/.test(await fails(post("/api/camps/roster", { keys: ["gone"] }))));

finish("camps");
