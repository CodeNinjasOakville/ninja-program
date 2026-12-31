// The MyStudio participants export (every student): reviewed first, new students go on the roster as
// "Unscheduled", and the class schedule import then swaps that for their real classes.
import { check, finish } from "./helpers.mjs";
import { openDatabase, closeDatabase, conn } from "../js/core/db.js";
import { handleRequest } from "../js/api/index.js";

const call = (method, url, body, file) => handleRequest(method, url, body, file);
const importFile = (text) => call("POST", "/api/active-ninjas/import", undefined, { text: async () => text });
const confirm = (p, extra = {}) => call("POST", "/api/active-ninjas/import/confirm", {
  people: p.people, updates: p.updates.map((u) => ({ ...u, remove: u.remove.filter((r) => r.suggested) })), ...extra,
});
const ninjaOf = (name) => conn.get("SELECT * FROM ninjas WHERE name = ?", [name]);
const classesOf = (name) => conn.all("SELECT * FROM active_ninjas WHERE name = ? ORDER BY id", [name]);

// The header exactly as MyStudio writes it.
const HEADER = 'Participant Id, Participant First Name,Participant Last Name,Customer First Name,Customer Last Name,Tags,Mobile Phone,Email,Birthday,Age,Rank,Belt Size,Skills Progress,Last Advanced,Last Attendance,Attendance Limits,Attendance Progress,Total Attendance Count,Attendance Last 14 Days,Attendance Last 30 Days,Attendance Last 90 Days,Attendance Last 120 Days,Registration Method,Source,Paid Marketing ID,Membership,Next Payment Date,Next Payment Amount,Bill Past Due,End Date,Registration Date,Status,Cancellation Reason,"First Day in Program","Ninja Username",Custom Field 1,Custom Value 1,Address';
let id = 100;
const row = (first, last, pFirst, pLast, phone, email, rank, status, membership = "CODE NINJAS: CREATE, CREATE: Lite (1x/Week)") =>
  `"${id++}","${first}","${last}","${pFirst}","${pLast}","","${phone}","${email}","Jul 15, 2018","8","${rank}","-",,,''14 days ago'',4 per month,,"4","1","3","4","4","Staff POS","","","${membership}","Jan 14, 2027","222.72","0.00","","Nov 15, 2026","${status}",""," ","${first}.${last}","Gender","Female","1 Test Street,Oakville,ON,CA,L6H0A0"`;
const file = (...rows) => [HEADER, ...rows].join("\r\n") + "\r\n";

openDatabase(null);
const add = (name, belt, day, family) => call("POST", "/api/active-ninjas/person", { name, belt, family, sessions: [{ day, time_slot: "4 PM - 5 PM" }] });
await add("Sam Park", "White", "Tuesday", { name: "Jin Park", email: "park@x.com", phone: "416-555-0199" });
await add("Leo Kim", "Green", "Monday", { name: "", email: "kim@x.com", phone: "" });
await add("Daniel K", "", "Friday", {});
await add("Old Timer", "Blue", "Friday", {});
await call("POST", "/api/leads", { ninja_name: "Mia Lee", email: "lee@x.com" });

const full = file(
  row("Mia", "Lee", "Grace", "Lee", "9055550101", "lee@x.com", "White Belt", "Active"),
  row("NOAH", "LEE", "Grace", "Lee", "9055550101", "lee@x.com", "", "Active", "CODE NINJAS: JR, JR: Lite (1x/Week)"),
  row("Sam", "Park", "Jin", "Park", "4165550199", "park@x.com", "Orange Belt", "Active"),
  row("Leo", "Kim", "Ana", "Kim", "9055550102", "kim@x.com", "Purple Belt", "Cancelled"),
  row("Daniel", "Kinoshi", "Emi", "Kinoshi", "9055550103", "kinoshi@x.com", "Yellow Belt", "Active"),
  row("Gone", "Kid", "Pat", "Kid", "9055550104", "kid@x.com", "White Belt", "Cancelled"),
  // Two memberships, the old one first: still a student.
  row("Zoe", "Hall", "Kim", "Hall", "9055550105", "hall@x.com", "White Belt", "Cancelled"),
  row("Zoe", "Hall", "Kim", "Hall", "9055550105", "hall@x.com", "Yellow Belt", "Active"),
  row("Hana", "Ito", "Yui", "Ito", "9055550106", "ito@x.com", "White Belt", "On Hold"),
);

const p = await importFile(full);
const fresh = (name) => p.people.find((x) => x.name === name);
const upd = (name) => p.updates.find((x) => x.name === name);
check("recognised as a participants list, nothing applied yet", p.preview && p.kind === "participants" && !ninjaOf("Mia Lee"), p);
check("new students are offered once each", p.people.map((x) => x.name).join() === "Daniel Kinoshi,Hana Ito,Mia Lee,Noah Lee,Zoe Hall", p.people.map((x) => x.name));
check("parent, phone, belt and lead come along", fresh("Mia Lee").family.name === "Grace Lee" && fresh("Mia Lee").family.phone === "9055550101" &&
  fresh("Mia Lee").belt === "White" && !!fresh("Mia Lee").lead, fresh("Mia Lee"));
check("a JR membership is marked JR", fresh("Noah Lee").sessions[0].is_jr && !fresh("Mia Lee").sessions[0].is_jr);
check("a current membership wins over an old one", fresh("Zoe Hall").belt === "Yellow");
check("a shorter name on the roster is asked about", fresh("Daniel Kinoshi").similar_to === "Daniel K" && !fresh("Daniel Kinoshi").same_as.add.length, fresh("Daniel Kinoshi"));
check("a higher belt is a belt-up; classes are left alone", upd("Sam Park").belt.kind === "up" && !upd("Sam Park").add.length && !upd("Sam Park").remove.length, upd("Sam Park"));
check("cancelled but on the roster: removal offered, not ticked, no belt-up",
  upd("Leo Kim").status === "Cancelled" && upd("Leo Kim").remove.length === 1 && !upd("Leo Kim").remove[0].suggested && !upd("Leo Kim").belt, upd("Leo Kim"));
check("cancelled and not on the roster: left out", p.leftOut.join() === "Gone Kid", p.leftOut);
check("on the roster but not in the file", p.missing.some((m) => m.name === "Old Timer") && !p.missing.some((m) => m.name === "Sam Park"), p.missing);

const done = await confirm({ ...p, people: p.people.filter((x) => !x.similar_to) });
check("applied", done.addedNinjas === 4 && done.beltUps.length === 1 && done.linkedLeads === 1, done);
check("new students are Unscheduled", classesOf("Mia Lee").length === 1 && !classesOf("Mia Lee")[0].day && !classesOf("Mia Lee")[0].time_slot);
check("brother and sister share a family", ninjaOf("Mia Lee").family_uid && ninjaOf("Mia Lee").family_uid === ninjaOf("Noah Lee").family_uid);
check("Leo keeps his class", classesOf("Leo Kim").length === 1);

const again = await importFile(full);
check("same file again: nobody is added twice", again.people.map((x) => x.name).join() === "Daniel Kinoshi" && !again.updates.some((u) => u.add.length), again);

// The class schedule replaces "Unscheduled" with the real class.
const schedule = await importFile('Date, Time, Class name, Participant name, Customer name, Email address, Phone number \n"Monday, Jan 4",04:00 PM,CREATE,Mia Lee,Grace Lee,lee@x.com,9055550101');
const mia = schedule.updates.find((u) => u.name === "Mia Lee");
check("schedule import ticks the Unscheduled entry for removal", mia.add.length === 1 && mia.remove.length === 1 && mia.remove[0].suggested, mia);
await confirm(schedule);
check("only the real class is left", classesOf("Mia Lee").map((c) => c.day).join() === "Monday", classesOf("Mia Lee"));

// Taken off the roster here, still a student there: offered again.
conn.run("DELETE FROM active_ninjas WHERE name = 'Mia Lee'");
const back = await importFile(full);
check("a student with no classes is offered for the roster", back.updates.find((u) => u.name === "Mia Lee").add.length === 1);

let error = null;
try { await importFile(HEADER + "\n"); } catch (e) { error = e; }
check("an empty export says so", error && /no Ninjas/.test(error.message), error);

closeDatabase();
finish("Participants import");
