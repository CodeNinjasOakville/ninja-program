// The parent page (parent.html). The parent types their Ninja's code; the shared database checks it
// (parent_view in supabase/schema.sql) and sends back that one Ninja's checklist and notes, or
// nothing. This page uses only the project's public key, so without a right code there is nothing
// it can read. Codes are kept on this device only if the parent ticks "Remember".

import { SUPABASE_URL, SUPABASE_ANON_KEY } from "../sync/config.js";
import { normalizeCode, parentPortalModel } from "../lib/parent_portal.js";

if (window.top !== window.self) {
  document.documentElement.replaceChildren();
  throw new Error("This page cannot be shown inside a frame.");
}

const KEY = "ninja.parentCode";
const $ = (id) => document.getElementById(id);
const store = {
  get() { try { return localStorage.getItem(KEY) || ""; } catch (_) { return ""; } },
  set(v) { try { localStorage.setItem(KEY, v); } catch (_) { /* storage blocked */ } },
  clear() { try { localStorage.removeItem(KEY); } catch (_) { /* storage blocked */ } },
};

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function niceDate(raw) {
  const s = String(raw || "");
  const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(" ", "T") + "Z");
  return isNaN(d) ? "" : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

async function ask(code) {
  let res;
  try {
    const origin = new URL(SUPABASE_URL).origin;
    res = await fetch(origin + "/rest/v1/rpc/parent_view", {
      method: "POST",
      headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ p_code: code }),
      referrerPolicy: "no-referrer",
    });
  } catch (_) {
    throw new Error("Can't reach the server. Check your internet connection and try again.");
  }
  if (res.status === 429) throw new Error("Too many tries. Please wait a minute and try again.");
  if (!res.ok) throw new Error("Something went wrong on our side. Please try again later.");
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

let wrongTries = 0;
let current = "";

function showError(message) {
  $("codeError").textContent = message;
  $("codeError").hidden = !message;
}

function showCodeBox() {
  $("result").hidden = true;
  $("codeBox").hidden = false;
  $("code").focus();
}

function render(model) {
  $("ninjaName").textContent = `${model.name}'s progress`;
  $("ninjaBelt").textContent = model.belt ? `${model.belt} belt` : "";
  $("ninjaBelt").hidden = !model.belt;

  const counts = $("counts");
  counts.replaceChildren();
  [["done", "Got it!"], ["working", "Working on it"], ["needs_work", "Practising"]].forEach(([k, label]) => {
    const box = el("div", "count " + k);
    box.append(el("b", "", String(model.counts[k])), el("span", "", label));
    counts.appendChild(box);
  });

  const skills = $("skills");
  skills.replaceChildren();
  model.areas.forEach((group) => {
    const area = el("div", "area");
    area.appendChild(el("h3", "", group.area));
    group.items.forEach((item) => {
      const row = el("div", "skill");
      row.append(el("span", "", item.skill), el("span", "status " + (item.status || "todo"), item.label));
      area.appendChild(row);
    });
    skills.appendChild(area);
  });

  const notes = $("notes");
  notes.replaceChildren();
  if (!model.notes.length) notes.appendChild(el("p", "small", "No notes yet. Check back after the next class!"));
  model.notes.forEach((n) => {
    const box = el("div", "note", n.text);
    box.appendChild(el("div", "note-meta", [niceDate(n.created_at), n.author ? "Sensei " + n.author : ""].filter(Boolean).join(" · ")));
    notes.appendChild(box);
  });

  $("codeBox").hidden = true;
  $("result").hidden = false;
  document.title = `${model.name}'s progress - Code Ninjas`;
}

async function open(code, { quiet = false } = {}) {
  const button = $("showBtn");
  button.disabled = true;
  showError("");
  try {
    const model = parentPortalModel(await ask(code));
    if (!model) {
      wrongTries++;
      if (quiet) { store.clear(); showCodeBox(); return; }
      showError("That code didn't work. Check it and try again, or ask us for a new one.");
      return;
    }
    wrongTries = 0;
    current = code;
    if ($("remember").checked) store.set(code); else store.clear();
    render(model);
  } catch (error) {
    if (quiet) showCodeBox();
    showError(error.message);
  } finally {
    // Slow down someone trying codes one after another.
    setTimeout(() => { button.disabled = false; }, Math.min(30000, wrongTries > 3 ? 2000 * wrongTries : 0));
  }
}

$("codeForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const code = normalizeCode($("code").value);
  if (!code) { showError("A parent code has 12 letters and numbers, like ABCD-EFGH-JKLM."); return; }
  open(code);
});
$("refreshBtn").addEventListener("click", () => { if (current) open(current); });
$("forgetBtn").addEventListener("click", () => {
  store.clear();
  current = "";
  $("code").value = "";
  document.title = "JR Ninja progress - Code Ninjas";
  showCodeBox();
});

const saved = normalizeCode(store.get());
if (saved) open(saved, { quiet: true }); else showCodeBox();
