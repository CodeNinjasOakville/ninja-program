// The parent page (parent.html): a parent types their Ninja's code and sees that Ninja's JR skills
// checklist and the senseis' notes - nothing else. The code is checked by the shared database
// (parent_view in supabase/schema.sql); this file only tidies what comes back, and writes the email
// that sends a parent their link and code (the "Parent link" button on a JR card).

import { DEFAULT_JR_SKILLS, buildChecklist, parseSkills } from "./jr_skills.js";

export const PARENT_PAGE = "parent.html";
/** Copied (Cc) on every parent-link email, so the center has a record of what went out. */
export const RECORD_EMAIL = "oakvilleonca@codeninjas.com";
const CODE_CHARS = /[^A-Z0-9]/g;

/** "abcd efgh-jklm" -> "ABCD-EFGH-JKLM"; "" when it isn't 12 letters / digits. */
export function normalizeCode(raw) {
  const c = String(raw || "").toUpperCase().replace(CODE_CHARS, "");
  return c.length === 12 ? `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}` : "";
}

// What parents see for each status. Gentler words than the staff screen's "Needs work".
export const PARENT_STATUS = {
  done: { label: "Got it!", order: 0 },
  working: { label: "Working on it", order: 1 },
  needs_work: { label: "Practising more", order: 2 },
  "": { label: "Coming up", order: 3 },
};

/**
 * What parent_view returned -> what the page shows:
 * { name, belt, areas: [{area, items: [{skill, status, label}]}], counts: {done, working, needs_work, todo},
 *   notes: [{text, author, created_at}] newest first }. null stays null (wrong code).
 */
export function parentPortalModel(data) {
  if (!data || typeof data !== "object") return null;
  const lines = Array.isArray(data.skill_list) && data.skill_list.length ? data.skill_list : DEFAULT_JR_SKILLS;
  const skills = parseSkills(lines);
  const notes = (Array.isArray(data.notes) ? data.notes : [])
    .filter((n) => n && String(n.note || "").trim())
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || (b.id || 0) - (a.id || 0));
  const checklist = buildChecklist(skills, notes, Array.isArray(data.set) ? data.set : []);
  const areas = [];
  const counts = { done: 0, working: 0, needs_work: 0, todo: 0 };
  for (const item of checklist) {
    let group = areas.find((a) => a.area === item.area);
    if (!group) { group = { area: item.area, items: [] }; areas.push(group); }
    group.items.push({ skill: item.skill, status: item.status, label: PARENT_STATUS[item.status || ""].label });
    counts[item.status || "todo"]++;
  }
  return {
    name: String(data.name || "").trim() || "Your Ninja",
    belt: String(data.belt || "").trim(),
    areas, counts,
    notes: notes.map((n) => ({ text: String(n.note).trim(), author: String(n.author || "").trim(), created_at: String(n.created_at || "") })),
  };
}

/** The parent page's address next to this page: "https://site/app/parent.html". */
export function parentPageUrl(here) {
  const url = new URL(PARENT_PAGE, here);
  url.search = "";
  url.hash = "";
  return url.href;
}

const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "";

const joinNames = (names) => names.length <= 1 ? names[0] || "" : names.slice(0, -1).join(", ") + " and " + names[names.length - 1];

/**
 * The email that gives a parent their link and code: {subject, body}.
 * One Ninja: {ninja, code}. Brothers and sisters in one email: kids = [{ninja, code}, ...]
 * (each has their own code).
 */
export function parentLinkEmail({ ninja, parent, link, code, kids }) {
  const list = (kids && kids.length ? kids : [{ ninja, code }]).map((k) => ({ name: firstName(k.ninja) || "your Ninja", code: k.code }));
  const hello = firstName(parent);
  const names = joinNames(list.map((k) => k.name));
  const one = list.length === 1;
  let host = "";
  try { host = new URL(link).host; } catch (_) { /* not a full address */ }
  // Outlook sometimes won't open a link it hasn't seen before ("can't verify this link is safe").
  const safety =
    `If Outlook (or your email app) says it can't open the link or can't verify that it is safe, don't worry: ` +
    `that only happens because our progress page is new to it. The page is ours` + (host ? ` (the address starts with ${host})` : "") +
    `, and it only shows the checklist and notes once you type in the code. ` +
    `You can choose to open it anyway (the button may say Continue, Open or Proceed), ` +
    `or copy the address above and paste it into your web browser's address bar.\n\n`;
  const codeStep = one
    ? `2. Type in ${names}'s parent code: ${list[0].code}\n`
    : `2. Type in the parent code of the Ninja you want to see:\n` + list.map((k) => `   ${k.name}: ${k.code}\n`).join("");
  return {
    subject: one ? `${names}'s JR progress page at Code Ninjas` : `${names}'s JR progress pages at Code Ninjas`,
    body:
      `Hi${hello ? " " + hello : ""},\n\n` +
      `You can now follow ${names}'s progress in our JR program online: the skills checklist and the notes our senseis write after class.\n\n` +
      `1. Open this page: ${link}\n` +
      codeStep + `\n` +
      safety +
      (one
        ? `The code only shows ${names}'s checklist and notes. Please keep it private: anyone who has it can see them. `
        : `Each code only shows that one Ninja's checklist and notes. Please keep the codes private: anyone who has one can see them. `) +
      `If you ever need a new code, just reply to this email.\n\n` +
      `See you at the dojo!\n`,
  };
}
