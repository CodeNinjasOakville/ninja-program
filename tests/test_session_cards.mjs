// JR session cards (printed, 6 per page) and the parent page's helpers (parent codes, the checklist a
// parent sees, the email that sends the link). The code check itself is in the shared database
// (parent_view in supabase/schema.sql).
import { check, finish } from "./helpers.mjs";
import { openDatabase, closeDatabase, conn } from "../js/core/db.js";
import { handleRequest } from "../js/api/index.js";
import { cardSkills, DEFAULT_CARD_SKILLS, MAX_SKILLS } from "../js/pdf/session_cards.js";
import { DEFAULT_JR_SKILLS, parseSkills } from "../js/lib/jr_skills.js";
import { normalizeCode, parentPortalModel, parentPageUrl, parentLinkEmail } from "../js/lib/parent_portal.js";

const call = (method, url, body) => handleRequest(method, url, body);
const pages = async (result) => (await globalThis.PDFLib.PDFDocument.load(result.bytes)).getPageCount();

// ---- which skills go on a card
const all = parseSkills(DEFAULT_JR_SKILLS);
const usual = cardSkills(all, []);
check("usual card skills come from the checklist", usual.length === MAX_SKILLS && usual.every((s) => DEFAULT_CARD_SKILLS.includes(s)), usual);
check("picked skills are kept, in order, unknown ones dropped", JSON.stringify(cardSkills(all, ["loops", "Nope", "Counting"])) === '["Loops","Counting"]');
check("never more than 12", cardSkills(all, all.map((s) => s.label)).length === MAX_SKILLS);
check("a custom checklist with none of the usual skills uses its first skills",
  JSON.stringify(cardSkills(parseSkills(["Art: Drawing", "Art: Colours"]), [])) === '["Drawing","Colours"]');

// ---- the cards
openDatabase(null);
await call("POST", "/api/active-ninjas/person", { name: "Mia Lee", sessions: [{ day: "Monday", time_slot: "5 PM - 6 PM", is_jr: true }] });
await call("POST", "/api/active-ninjas/person", { name: "Zoe Chan", sessions: [{ day: "Monday", time_slot: "4 PM - 5 PM", is_jr: true }, { day: "Friday", time_slot: "4 PM", is_jr: true }] });
await call("POST", "/api/active-ninjas/person", { name: "Sam Park", sessions: [{ day: "Monday", time_slot: "4 PM - 5 PM" }] });
conn.run("UPDATE active_ninjas SET is_jr = 1 WHERE name IN ('Mia Lee', 'Zoe Chan')");

const options = await call("GET", "/api/jr-session-cards/options");
const monday = options.days.find((d) => d.day === "Monday");
check("options: days with JR classes and how many JR Ninjas", monday && monday.ninjas === 2 && options.days.some((d) => d.day === "Friday" && d.ninjas === 1), options.days);
check("options: skills with their area, and the usual picks", options.skills.some((s) => s.label === "Loops" && s.area === "Coding") && options.picked.length === MAX_SKILLS);

const blank = await call("POST", "/api/jr-session-cards", { day: "", pages: 2 });
check("blank cards: 6 per page", blank.count === 12 && blank.named === 0 && (await pages(blank)) === 2, blank.count);
const capped = await call("POST", "/api/jr-session-cards", { pages: 999 });
check("blank pages are capped", capped.pages === 20);
const day = await call("POST", "/api/jr-session-cards", { day: "Monday", skills: ["Loops"], portal: "example.org/parent.html" });
check("a day's cards: one per JR Ninja (not Sam), last page filled with blanks", day.named === 2 && day.count === 6 && (await pages(day)) === 1, day);
check("named file", day.filename === "JR Session Cards - Monday.pdf", day.filename);
let refused = null;
try { await call("POST", "/api/jr-session-cards", { day: "Sunday" }); } catch (e) { refused = e; }
check("a day with no JR Ninjas is refused", refused && refused.status === 400 && /Sunday/.test(refused.message), refused && refused.message);
closeDatabase();

// ---- parent codes and the parent page
check("code tidied", normalizeCode(" abcd efgh-jkl m ") === "ABCD-EFGH-JKLM");
check("wrong length is no code", normalizeCode("ABCD-EFGH") === "" && normalizeCode("") === "" && normalizeCode("ABCD-EFGH-JKLMN") === "");
check("parent page next to the app", parentPageUrl("https://x.github.io/ninja-program/index.html?a=1#b") === "https://x.github.io/ninja-program/parent.html");
check("parent page from the folder address", parentPageUrl("https://x.github.io/ninja-program/") === "https://x.github.io/ninja-program/parent.html");

check("wrong code shows nothing", parentPortalModel(null) === null);
const model = parentPortalModel({
  name: "Mia", belt: "White",
  skill_list: ["Coding: Loops | loop*", "Math: Counting | count*", "Other: Plugo | plugo"],
  notes: [
    { id: 1, note: "Struggles with loops.", author: "Kim", created_at: "2026-12-01 18:00:00" },
    { id: 2, note: "Finished counting to 100!", author: "Kim", created_at: "2026-12-08 18:00:00" },
  ],
  set: [{ skill: "Loops", status: "working" }],
});
const item = (skill) => model.areas.flatMap((a) => a.items).find((i) => i.skill === skill);
check("parent view: sensei's status wins", item("Loops").status === "working" && item("Loops").label === "Working on it");
check("parent view: status from the notes", item("Counting").status === "done" && item("Counting").label === "Got it!");
check("parent view: nothing yet = coming up", item("Plugo").status === "" && item("Plugo").label === "Coming up");
check("parent view: counts", JSON.stringify(model.counts) === '{"done":1,"working":1,"needs_work":0,"todo":1}', model.counts);
check("parent view: notes newest first", model.notes[0].text === "Finished counting to 100!" && model.notes.length === 2);
check("parent view: areas in checklist order", model.areas.map((a) => a.area).join() === "Coding,Math,Other");
check("parent view: no skill list = the starter list", parentPortalModel({ name: "Leo", notes: [], set: [] }).areas.length > 2);

const email = parentLinkEmail({ ninja: "Mia Lee", parent: "Anna Lee", link: "https://x/parent.html", code: "ABCD-EFGH-JKLM" });
check("email: subject has the first name only", email.subject === "Mia's JR progress page at Code Ninjas", email.subject);
check("email: greeting, link and code", /^Hi Anna,/.test(email.body) && email.body.includes("https://x/parent.html") && email.body.includes("ABCD-EFGH-JKLM"));
check("email: what to do if Outlook says the link isn't safe",
  /can't verify that it is safe/.test(email.body) && /paste it into your web browser/.test(email.body));
check("email: names the page's address so the parent can check it",
  parentLinkEmail({ ninja: "Mia", link: "https://cn.github.io/ninja-program/parent.html", code: "c" }).body.includes("starts with cn.github.io"));
check("email: no full last name", !email.body.includes("Lee"));
check("email: no parent name", /^Hi,/.test(parentLinkEmail({ ninja: "Mia", parent: "", link: "l", code: "c" }).body));

const both = parentLinkEmail({ parent: "Anna Lee", link: "https://x/parent.html",
  kids: [{ ninja: "Mia Lee", code: "AAAA-BBBB-CCCC" }, { ninja: "Leo Lee", code: "DDDD-EEEE-FFFF" }] });
check("brothers and sisters: one email naming both", both.subject === "Mia and Leo's JR progress pages at Code Ninjas", both.subject);
check("brothers and sisters: each code with its Ninja", both.body.includes("Mia: AAAA-BBBB-CCCC") && both.body.includes("Leo: DDDD-EEEE-FFFF"));
check("brothers and sisters: no last name", !both.body.includes("Lee"));

finish("session cards + parent page");
