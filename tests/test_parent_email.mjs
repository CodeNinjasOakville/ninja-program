// "Email parents" on the Ninjas page: one entry per family, names filled in, Outlook links.
import { check, finish } from "./helpers.mjs";
import { openDatabase, closeDatabase } from "../js/core/db.js";
import { handleRequest } from "../js/api/index.js";
import { setProfile } from "../js/core/role.js";
import {
  cleanTemplates, templatesFrom, missedTextFrom,
  splitEmails, joinNames, findBlanks, fillBlanks, niceDate, splitPhones, familyRecipients, familyText, MISSED_TEXT, emailRecipients, fillTemplate, composeLink, groupEmailLinks, familyEmailLink,
  MAX_PER_EMAIL, MAX_LINK_LENGTH, TEMPLATES,
} from "../js/lib/parent_email.js";

const rows = [
  { id: 1, name: "Mia Lee", ninja_uid: "n-mia-lee", day: "Monday", family_name: "Grace Lee", family_email: "Lee@X.com" },
  { id: 2, name: "Mia Lee", ninja_uid: "n-mia-lee", day: "Wednesday", family_name: "Grace Lee", family_email: "lee@x.com" },
  { id: 3, name: "Leo Lee", ninja_uid: "n-leo-lee", day: "Monday", family_name: "Grace Lee", family_email: "lee@x.com" },
  { id: 4, name: "Sam Roy", ninja_uid: "n-sam-roy", day: "Tuesday", family_name: "Pat Roy", family_email: "pat@roy.ca; alex@roy.ca" },
  { id: 5, name: "Ava Kim", ninja_uid: "n-ava-kim", day: "Monday", family_name: "Jo Kim", family_email: "" },
  { id: 6, name: "Zed", ninja_uid: "", day: "Drop-in", family_name: "", family_email: "not an email" },
];

// ---- addresses
check("splits several addresses and lowercases them", JSON.stringify(splitEmails("A@b.com; c@d.ca, <e@f.org>")) === '["a@b.com","c@d.ca","e@f.org"]');
check("ignores text that is not an email", splitEmails("call mom").length === 0);
check("joins names nicely", joinNames(["Mia"]) === "Mia" && joinNames(["Mia", "Leo"]) === "Mia and Leo" && joinNames(["A", "B", "C"]) === "A, B and C");

// ---- who gets an email
const { families, missing } = emailRecipients(rows);
check("one email per family, not per class or per child", families.length === 2, families.map((f) => f.key));
const lee = families.find((f) => f.parentName === "Grace Lee");
check("a parent with two Ninjas is listed once with both", lee && lee.ninjas.map((n) => n.name).join(",") === "Leo Lee,Mia Lee");
check("their class days are in week order", lee && lee.days.join(",") === "Monday,Wednesday", lee && lee.days);
const roy = families.find((f) => f.parentName === "Pat Roy");
check("both addresses in one email box are used", roy && roy.emails.join(",") === "pat@roy.ca,alex@roy.ca");
check("Ninjas with no parent email are listed as missing", missing.map((m) => m.name).join(",") === "Ava Kim,Zed", missing);

// ---- fill-ins
const body = "Hi {parent}, {ninja} will miss their {day} class.";
check("one parent: their names and days", fillTemplate(body, lee) === "Hi Grace, Leo and Mia will miss their Monday and Wednesday class.", fillTemplate(body, lee));
check("one day chosen: that day, not all their days", fillTemplate(body, lee, { day: "Monday" }).includes("their Monday class"));
check("everyone at once: general words", fillTemplate(body, null) === "Hi Ninja families, your Ninja will miss their regular class.", fillTemplate(body, null));
check("fill-ins ignore case and spaces", fillTemplate("{ Parent }", lee) === "Grace");
check("no parent name: 'there'", fillTemplate("Hi {parent}", { parentName: "", ninjas: [{ name: "Mia" }], days: [] }) === "Hi there");
check("templates exist, blank first", TEMPLATES[0].id === "blank" && TEMPLATES.some((t) => /holiday/i.test(t.label)));

// ---- Outlook links
const office = composeLink("office", { to: ["a@b.com"], subject: "Hi & bye", body: "Line 1\nLine 2" });
check("work Outlook link", office.startsWith("https://outlook.office.com/mail/deeplink/compose?to=a%40b.com&subject=Hi%20%26%20bye&body=Line%201%0ALine%202"), office);
check("personal Outlook link", composeLink("live", { bcc: ["a@b.com", "c@d.com"] }).startsWith("https://outlook.live.com/mail/0/deeplink/compose?bcc=a%40b.com;c%40d.com"));
check("Cc in an Outlook link", composeLink("office", { to: ["p@x.com"], cc: ["rec@cn.com"] }).includes("to=p%40x.com&cc=rec%40cn.com&"));
check("Cc in a mailto link", composeLink("mailto", { to: ["p@x.com"], cc: ["rec@cn.com"] }).startsWith("mailto:p%40x.com?cc=rec%40cn.com"));
check("center mailbox link", composeLink("center", { to: ["p@x.com"], subject: "S" }).startsWith("https://outlook.office.com/mail/oakvilleonca@codeninjas.com/deeplink/compose?to=p%40x.com"));
const { RECORD_BCC } = await import("../js/lib/parent_email.js");
check("record address", RECORD_BCC === "oakvilleonca@codeninjas.com");
const mailto = composeLink("mailto", { bcc: ["a@b.com"], subject: "S", body: "x\ny" });
check("email app link", mailto === "mailto:?bcc=a%40b.com&subject=S&body=x%0D%0Ay", mailto);

const group = groupEmailLinks("office", families, { subject: "Closed {day}", body, day: "Monday" });
check("everyone at once: one email, all parents in Bcc, nobody in To", group.length === 1 && group[0].emails.length === 3
  && group[0].link.includes("bcc=") && !group[0].link.includes("to="), group);
check("everyone at once: general fill-ins", decodeURIComponent(group[0].link).includes("Hi Ninja families, your Ninja will miss their Monday class"));

const many = Array.from({ length: 130 }, (_, i) => ({ emails: [`parent${i}@example.com`], parentName: "P", ninjas: [], days: [] }));
check("one email to everyone: center in Bcc, not counted as a parent",
  group.every((b) => b.bcc.includes("oakvilleonca@codeninjas.com") && !b.emails.includes("oakvilleonca@codeninjas.com") && b.link.includes("oakvilleonca%40codeninjas.com")));
const batches = groupEmailLinks("office", many, { subject: "S", body: "B" });
check("many parents are split into several emails", batches.length === 3 && batches.every((b) => b.emails.length <= MAX_PER_EMAIL), batches.map((b) => b.emails.length));
check("every parent is in exactly one batch", batches.flatMap((b) => b.emails).length === 130);
check("each link stays short enough", batches.every((b) => b.link.length <= MAX_LINK_LENGTH));
const longBody = "x".repeat(7000);
const longBatches = groupEmailLinks("office", many.slice(0, 60), { subject: "S", body: longBody });
check("a long message makes smaller batches", longBatches.length > 2, longBatches.map((b) => b.emails.length));

const one = familyEmailLink("office", roy, { subject: "For {ninja}", body });
check("one email per parent: addressed to them, center in Bcc", one.link.includes("to=pat%40roy.ca;alex%40roy.ca") && one.link.includes("bcc=oakvilleonca%40codeninjas.com"), one.link);
check("one email per parent: their names filled in", one.subject === "For Sam" && one.body.startsWith("Hi Pat, Sam will miss their Tuesday class"));

// ---- [square bracket] blanks
check("finds each blank once, in order, in subject and message",
  JSON.stringify(findBlanks("Closed [first day]", "From [First Day] to [last day] for [how long]")) === '["first day","last day","how long"]');
check("fills blanks whatever the case", fillBlanks("From [First Day] to [last day]", { "first day": "Dec 24" }) === "From Dec 24 to [last day]");
check("an empty box leaves the blank showing", fillBlanks("[reason]", { reason: "  " }) === "[reason]");
check("dates are written out", niceDate("2026-12-24") === "Thursday, December 24", niceDate("2026-12-24"));
const holiday = TEMPLATES.find((t) => t.id === "holiday");
const blanks = { "first day": "Thursday, December 24", "last day": "Friday, January 1", "how long": "one week" };
const filledGroup = groupEmailLinks("office", families, { subject: holiday.subject, body: holiday.body, blanks })[0];
check("everyone at once: blanks filled in", filledGroup.body.includes("from Thursday, December 24 to Friday, January 1")
  && filledGroup.body.includes("by one week") && !/\[/.test(filledGroup.body), filledGroup.body);
const filledOne = familyEmailLink("office", lee, { subject: holiday.subject, body: holiday.body, blanks });
check("one email per parent: blanks and names filled in", filledOne.body.startsWith("Hi Grace,") && filledOne.body.includes("by one week")
  && decodeURIComponent(filledOne.link).includes("December 24"));

// ---- Missed a class: a text per family (phone or not), email as the backup
const missedRows = [
  { id: 1, name: "Mia Lee", ninja_uid: "n-mia-lee", day: "Monday", time_slot: "4 PM", family_name: "Grace Lee", family_email: "lee@x.com", family_phone: "905-555-0101" },
  { id: 3, name: "Leo Lee", ninja_uid: "n-leo-lee", day: "Monday", time_slot: "5 PM", family_name: "Grace Lee", family_email: "lee@x.com", family_phone: "(905) 555-0101" },
  { id: 5, name: "Ava Kim", ninja_uid: "n-ava-kim", day: "Monday", time_slot: "4 PM", family_name: "Jo Kim", family_email: "", family_phone: "416 555 0199" },
  { id: 7, name: "Max Oz", ninja_uid: "n-max-oz", day: "Monday", time_slot: "4 PM", family_name: "", family_email: "", family_phone: "" },
];
check("phone numbers: same digits count once", splitPhones("905-555-0101, (905) 555-0101; 416 555 0199").length === 2);
const fams = familyRecipients(missedRows);
check("families without an email are included (for texting)", fams.length === 3, fams.map((f) => f.key));
const kim = fams.find((f) => f.parentName === "Jo Kim");
check("a phone-only family has its number", kim && kim.phones[0] === "416 555 0199" && !kim.emails.length);
const leeF = fams.find((f) => f.parentName === "Grace Lee");
check("brothers and sisters: one text, both times", leeF && leeF.ninjas.length === 2 && leeF.times.join(",") === "4 PM,5 PM");
const txt = familyText(kim, MISSED_TEXT, { day: "Monday", blanks: { "class date": niceDate("2026-12-14") } });
check("missed-class text is filled in", txt.startsWith("Hi Jo, Ava was not at their Monday 4 PM class on Monday, December 14.") && !/[\[{]/.test(txt), txt);
check("{time} disappears cleanly when there is none", fillTemplate("their {day} {time} class", null, { day: "Monday" }) === "their Monday class");
const missedTpl = TEMPLATES.find((t) => t.id === "missed");
const missedMail = familyEmailLink("office", leeF, { subject: missedTpl.subject, body: missedTpl.body, day: "Monday", blanks: { "class date": "Monday, December 14" } });
check("missed-class email: addressed to the parent with names filled in", missedMail.subject === "Leo and Mia missed class on Monday, December 14"
  && missedMail.body.includes("at their Monday 4 PM and 5 PM class"), missedMail.subject + " / " + missedMail.body);

// ---- Templates admins make or change (Settings -> Message templates)
check("until an admin saves some: Blank, then the built-in templates", JSON.stringify(templatesFrom(null).map((t) => t.id)) === JSON.stringify(TEMPLATES.map((t) => t.id)));
check("built-in missed-class text until one is saved", missedTextFrom(null) === MISSED_TEXT && missedTextFrom({ missed_text: "Hi {parent}" }) === "Hi {parent}");
const cleaned = cleanTemplates([
  { id: "holiday", label: " Holiday ", subject: "Closed", body: "Hi {parent}\r\nBye" },
  { id: "", label: "Picture day", subject: "", body: "Smile" },
  { id: "", label: "Picture day", subject: "", body: "Again" },
  { id: "", label: "", subject: "", body: "  " },
  { id: "blank", label: "My blank", subject: "", body: "x" },
]);
check("names trimmed, Windows line breaks fixed", cleaned[0].label === "Holiday" && cleaned[0].body === "Hi {parent}\nBye");
check("new templates get an id from their name, never repeated", cleaned[1].id === "picture-day" && cleaned[2].id === "picture-day-2", cleaned.map((t) => t.id));
check("an empty new template is skipped, and nothing can take Blank's place", !cleaned.some((t) => t.id === "blank") && cleaned.length === 7, cleaned.map((t) => t.id));
check("the missed-class and camp templates are always kept, also for a team that saved its own before", templatesFrom({ templates: [{ id: "x", label: "X", subject: "", body: "" }] }).some((t) => t.id === "camp-files") && ["missed", "camp", "camp-files"].every((id) => cleaned.some((t) => t.id === id)));
let threw = "";
try { cleanTemplates([{ label: "", subject: "Hi", body: "x" }]); } catch (e) { threw = e.message; }
check("a template needs a name", /name/i.test(threw), threw);
check("saved templates come after Blank", JSON.stringify(templatesFrom({ templates: cleaned }).map((t) => t.id).slice(0, 3)) === '["blank","holiday","picture-day"]');

openDatabase(null);
const before = await handleRequest("GET", "/api/message-templates");
check("route: built-in templates on a new database", !before.saved && before.templates.some((t) => t.id === "holiday") && before.missed_text === MISSED_TEXT);
const savedT = await handleRequest("PUT", "/api/message-templates", {
  templates: [{ id: "", label: "Picture day", subject: "Picture day on [date]", body: "Hi {parent}, ..." }, ...before.templates.filter((t) => t.id === "missed")],
  missed_text: "Hi {parent}, {ninja} missed class.",
});
check("route: an admin saves templates", savedT.saved && savedT.templates.map((t) => t.id).join(",") === "blank,picture-day,missed,camp,camp-files", savedT.templates.map((t) => t.id));
const after = await handleRequest("GET", "/api/message-templates");
check("route: saved templates and text are kept (shared setting, synced to the team)", after.templates[1].label === "Picture day" && after.missed_text === "Hi {parent}, {ninja} missed class.");
setProfile({ email: "staff@example.com", role: "staff", locked: false });
let refused = null;
try { await handleRequest("PUT", "/api/message-templates", { templates: [] }); } catch (e) { refused = e; }
check("route: a regular account cannot change templates", refused && refused.status === 403 && /only an admin/i.test(refused.message), refused && refused.message);
check("route: a regular account still sees them", (await handleRequest("GET", "/api/message-templates")).templates[1].label === "Picture day");
setProfile({ email: "", role: "admin", locked: false });
closeDatabase();

finish("parent email");
