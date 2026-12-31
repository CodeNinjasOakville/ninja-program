// This file is loaded after sign-in, so a tab left open since an older version can put it on an old
// page, where a missing button would stop it here and leave every screen empty. If it can't start,
// download the whole new version and reload (once; js/main.js shows a message if that didn't help).
window.addEventListener("error", (e) => {
  if (typeof window.ninjaReload === "function" || !/\/js\/app\.js/.test(e.filename || "")) return;
  try {
    if (Date.now() - Number(sessionStorage.getItem("ninja.startRetried") || 0) < 60000) return;
    sessionStorage.setItem("ninja.startRetried", String(Date.now()));
  } catch (_) { return; }   // can't remember it: don't risk reloading for ever
  loadLatestVersion();
});

// ================================================================
// STATE
// ================================================================

let settings = {};
let leadsSelected = new Set();
let leadsDuplicatesOnly = false;
let beltsSelected = new Set();
let activeSelected = new Set();
let editingActiveId = null;
let editingLeadId = null;
let editingBeltId = null;
let activeView = "schedule";
let activeRowsCache = [];
let activeAllRowsCache = [];
let messageTemplates = null; // { templates, missed_text } from GET /api/message-templates (Settings -> Message templates) // the whole roster, whatever the search box says
let beltsRowsCache = [];
let rewardsRowsCache = [];

const LEAD_FIELD_DEFS = [
  { id: "ninja_name", title: "Ninja Name", type: "text", full: true },
  { id: "parent_name", title: "Parent Name", type: "text" },
  { id: "phone_number", title: "Phone Number", type: "text" },
  { id: "email", title: "Email", type: "text" },
  { id: "age", title: "Age", type: "text" },
  { id: "gbs_type", title: "GBS Type", type: "select", settingsKey: "gbs_types" },
  { id: "staff_name", title: "Staff Name", type: "text" },
  { id: "coding_experience", title: "Coding Experience", type: "select", settingsKey: "coding_experience_options" },
  { id: "gbs_date", title: "GBS Date", type: "text" },
  { id: "gbs_time", title: "GBS Time", type: "text" },
  { id: "post_gbs_follow_up", title: "Post GBS Follow-up", type: "select", settingsKey: "follow_up_options" },
  { id: "gbs_completed", title: "GBS Completed", type: "select", settingsKey: "gbs_completed_options" },
  { id: "comments", title: "Comments", type: "text", full: true },
];

const SETTINGS_LABELS = {
  gbs_types: "GBS Types",
  coding_experience_options: "Coding Experience Options",
  follow_up_options: "Post GBS Follow-up Options",
  gbs_completed_options: "GBS Completed Options",
  belt_options: "Belt Colors (lowest to highest)",
  jr_skills: "JR skills checklist - one per line: Area: Skill | words to look for in notes",
};

// ================================================================
// HELPERS
// ================================================================

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  attrs = attrs || {};
  Object.keys(attrs).forEach((key) => {
    if (key === "text") node.textContent = attrs[key];
    else node.setAttribute(key, attrs[key]);
  });
  (children || []).forEach((child) => node.appendChild(child));
  return node;
}

// The "server" now lives in the browser (js/api/*). window.ninjaApi is installed by
// js/main.js after sign-in; it accepts the same paths the Flask routes had.
async function api(path, options) {
  const method = ((options && options.method) || "GET").toUpperCase();
  const body = options && options.body ? JSON.parse(options.body) : undefined;
  try {
    return await window.ninjaApi(method, path, body);
  } catch (error) {
    // This screen asked for something the rest of the app doesn't know: right after an update the
    // browser can still be using saved copies of some old files. Offer to load the new version.
    if (error && error.status === 404 && error.message === "Not found.") {
      offerLatestVersion();
      throw new Error("The app was just updated and this browser is still using part of the old version.");
    }
    throw error;
  }
}

let latestVersionOffered = false;
async function offerLatestVersion(whatFailed) {
  if (latestVersionOffered) return;
  latestVersionOffered = true;
  const ok = await confirmDialog(
    "Load the new version",
    "The app was updated, but this browser is still using some saved files from the old version, " +
      `so ${whatFailed || "that button couldn't work"}.\n\nLoad the new version now? It only takes a moment.`
  );
  if (ok) await loadLatestVersion();
  else latestVersionOffered = false;
}

// Re-download every file this page uses (skipping the browser's saved copies), then reload.
async function loadLatestVersion() {
  const urls = new Set([location.href.split("#")[0]]);
  performance.getEntriesByType("resource").forEach((entry) => {
    const url = new URL(entry.name);
    if (url.origin === location.origin && /\.(js|css|wasm|html)$/.test(url.pathname)) urls.add(url.href);
  });
  await Promise.all([...urls].map((url) => fetch(url, { cache: "reload" }).catch(() => null)));
  location.reload();
}

async function apiUpload(path, file) {
  return window.ninjaApi("POST", path, undefined, file);
}

// Generated PDFs come back as bytes; save them as a download (what the old
// "as_attachment" download link did).
function openDownload(result) {
  const url = URL.createObjectURL(new Blob([result.bytes], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = result.filename || "download.pdf";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function showBanner(elId, message, type) {
  const banner = document.getElementById(elId);
  banner.textContent = message;
  banner.className = "banner show " + (type || "");
}

function hideBanner(elId) {
  const banner = document.getElementById(elId);
  banner.className = "banner";
}

// A banner with a one-line summary, a close button, and long lists folded into
// "show details" sections (closed until clicked) so they never cover the page.
// sections: [{ title, lines }] - empty ones are left out.
function showBannerWithDetails(elId, summary, sections, type) {
  const banner = document.getElementById(elId);
  banner.textContent = "";
  banner.className = "banner show " + (type || "");
  const close = el("button", { class: "banner-close", title: "Close", "aria-label": "Close", text: "×" });
  close.addEventListener("click", () => hideBanner(elId));
  banner.appendChild(el("div", { class: "banner-head" }, [el("span", { text: summary }), close]));
  sections.filter((section) => section.lines.length).forEach((section) => {
    banner.appendChild(el("details", { class: "banner-details" }, [
      el("summary", { text: `${section.title} (${section.lines.length})` }),
      el("div", { class: "banner-details-list", text: section.lines.join("\n") }),
    ]));
  });
}

// Result of a CSV import or bulk add: {successCount, errors, duplicates?}.
function showImportResult(elId, result, verb) {
  const duplicates = result.duplicates || [];
  const errors = result.errors || [];
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const parts = [`${count(result.successCount, "entry", "entries")} ${verb}.`];
  if (duplicates.length) parts.push(`${count(duplicates.length, "possible duplicate", "possible duplicates")} skipped.`);
  if (errors.length) parts.push(`${count(errors.length, "row", "rows")} could not be added.`);
  const type = duplicates.length || (errors.length && result.successCount > 0) ? "warning"
    : result.successCount > 0 ? "success" : "error";
  showBannerWithDetails(elId, parts.join(" "), [
    { title: "Possible duplicates skipped - check these by hand", lines: duplicates },
    { title: "Rows that could not be added", lines: errors },
  ], type);
}

function formatBeltName(belt) {
  if (!belt) return "";
  return belt.charAt(0).toUpperCase() + belt.slice(1).toLowerCase();
}

// ---- Reusable confirm modal ----

function confirmDialog(title, message) {
  return new Promise((resolve) => {
    document.getElementById("confirmModalTitle").textContent = title;
    document.getElementById("confirmModalMessage").textContent = message;
    const overlay = document.getElementById("confirmModalOverlay");
    overlay.classList.add("open");

    const okBtn = document.getElementById("confirmModalOk");
    const cancelBtn = document.getElementById("confirmModalCancel");

    function cleanup(result) {
      overlay.classList.remove("open");
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      resolve(result);
    }
    function onOk() { cleanup(true); }
    function onCancel() { cleanup(false); }

    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
  });
}


// True when `search` appears in any of the values (case-insensitive). Used by the
// tabs that filter in the browser (Rewards, Reward History).
function matchesSearch(values, search) {
  const q = String(search || "").trim().toLowerCase();
  return !q || values.some((v) => String(v === null || v === undefined ? "" : v).toLowerCase().includes(q));
}

// ---- Totem tags (shared by every tab) ----

function uniqueNames(names) {
  const seen = new Set();
  const result = [];
  names.forEach((n) => {
    const name = String(n || "").trim();
    const key = name.toLowerCase();
    if (name && !seen.has(key)) {
      seen.add(key);
      result.push(name);
    }
  });
  return result;
}

// selectedNames: names of rows the user ticked (may be empty)
// allNames:      names of every row currently shown
async function printTotemTagsForNames(selectedNames, allNames, bannerId, listLabel) {
  hideBanner(bannerId);

  let names = uniqueNames(selectedNames);
  if (names.length === 0) {
    names = uniqueNames(allNames);
    if (names.length === 0) {
      showBanner(bannerId, "There are no Ninjas to print tags for.", "error");
      return;
    }
    const ok = await confirmDialog(
      "Print Totem Tags",
      `Nothing is selected, so this will print a tag for each of the ${names.length} Ninja${names.length === 1 ? "" : "s"} currently shown in ${listLabel}. Continue?`
    );
    if (!ok) return;
  }

  await generateTotemTagsByName(names, bannerId);
}

async function generateTotemTagsByName(names, bannerId) {
  try {
    const result = await api("/api/totem-tags", {
      method: "POST",
      body: JSON.stringify({ names }),
    });
    showBanner(
      bannerId,
      `Generated ${result.count} totem tag${result.count === 1 ? "" : "s"}. Downloading...`,
      "success"
    );
    openDownload(result);
    showTagBelts(names);
  } catch (error) {
    showBanner(bannerId, error.message, "error");
  }
}

// The tags themselves never change colour or wording - this is only an on-screen list of
// which belt each printed tag gets attached to.
async function showTagBelts(names) {
  let rows;
  try {
    rows = await api("/api/belts/current", { method: "POST", body: JSON.stringify({ names }) });
  } catch (error) {
    return; // the tags still printed; the belt list is a convenience
  }

  const counts = {};
  const tbody = document.querySelector("#tagBeltsTable tbody");
  tbody.innerHTML = "";
  rows.forEach((row, i) => {
    counts[row.belt] = (counts[row.belt] || 0) + 1;
    const beltCell = row.belt
      ? el("td", { text: row.belt })
      : el("td", { class: "belt-unknown", text: "Not recorded" });
    tbody.appendChild(el("tr", {}, [el("td", { text: String(i + 1) }), el("td", { class: "person-name", text: row.name }), beltCell]));
  });

  const order = (settings.belt_options || []).map((b) => formatBeltName(b));
  const summary = Object.keys(counts)
    .filter((belt) => belt)
    .sort((a, b) => order.indexOf(a) - order.indexOf(b))
    .map((belt) => `${belt}: ${counts[belt]}`);
  if (counts[""]) summary.push(`Not recorded: ${counts[""]}`);
  document.getElementById("tagBeltsSummary").textContent = summary.join("  \u00b7  ");
  tagBeltNames = rows.map((r) => r.name);
  hideBanner("tagBeltsBanner");
  document.getElementById("tagBeltsModalOverlay").classList.add("open");
}

let tagBeltNames = []; // names in the list above, in tag order

// The same list as a page to print: name as it is on the tag, belt and a colour swatch.
document.getElementById("tagBeltsPrint").addEventListener("click", async () => {
  const btn = document.getElementById("tagBeltsPrint");
  btn.disabled = true;
  try {
    const result = await api("/api/totem-tags/belt-sheet", { method: "POST", body: JSON.stringify({ names: tagBeltNames }) });
    openDownload(result);
    showBanner("tagBeltsBanner", "Belt list downloaded.", "success");
  } catch (error) {
    showBanner("tagBeltsBanner", error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("tagBeltsClose").addEventListener("click", () => {
  document.getElementById("tagBeltsModalOverlay").classList.remove("open");
});

// ================================================================
// PAGES: Ninjas, Belts & Rewards (4 parts), Leads, Drive folders, Settings (+ account), Help (js/help/help_page.js)
// ================================================================

const PAGE_PANELS = { ninjas: ["active"], rewards: ["rewards", "belts", "history", "prints"], leads: ["leads"], camps: ["camps"], drive: ["drive"], settings: ["settings", "security"], help: ["help"], admin: ["admin"] };
let rewardsPart = "rewards"; // which part of Belts & Rewards is showing
// The parts of Leads (tabs inside the page) and the element each one shows; see applyLeadsView.
const LEADS_VIEWS = { upcoming: "upcomingLeads", inquiries: "inquiryLeads", messages: "leadMessages", table: "leadsTableWrap" };
let leadsView = "upcoming";

function loadPanel(panel) {
  // Leads and Belts change when the roster does (enrolled badges, renamed Ninjas), so they reload too.
  if (panel === "leads") loadLeads();
  if (panel === "belts") loadBelts();
  if (panel === "rewards") loadRewards();
  if (panel === "history") loadHistory();
  if (panel === "prints") loadPrints();
  if (panel === "active") loadActiveNinjas();
  if (panel === "drive") loadDriveFolders();
  if (panel === "camps") loadCamps();
  if (panel === "admin" && window.ninjaAdminPanel) window.ninjaAdminPanel.refresh();
}

function showPanels(panels) {
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", panels.includes(p.id.replace("tab-", ""))));
  panels.forEach(loadPanel);
}

function showPage(page) {
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.group === page));
  document.getElementById("rewardsSubtabs").style.display = page === "rewards" ? "flex" : "none";
  // Leads always opens on Upcoming GBS.
  if (page === "leads") { leadsView = "upcoming"; leadsDuplicatesOnly = false; applyLeadsView(); }
  showPanels(page === "rewards" ? [rewardsPart] : PAGE_PANELS[page]);
}

function showRewardsPart(part) {
  rewardsPart = part;
  document.querySelectorAll("#rewardsSubtabs .subtab-btn").forEach((b) => b.classList.toggle("active", b.dataset.panel === part));
  showPage("rewards");
}

document.querySelectorAll(".tab-btn").forEach((btn) => btn.addEventListener("click", () => showPage(btn.dataset.group)));
document.querySelectorAll("#rewardsSubtabs .subtab-btn").forEach((btn) => btn.addEventListener("click", () => showRewardsPart(btn.dataset.panel)));

// Drop-down menus ("Print", "More"): close after picking something, or when clicking elsewhere.
document.addEventListener("click", (e) => {
  document.querySelectorAll("details.menu[open]").forEach((menu) => {
    if (!menu.contains(e.target) || e.target.closest(".menu-items button")) menu.removeAttribute("open");
  });
});

// Menus line up with the right edge of their button; on a small screen that can run off the left
// side, so slide the open menu back into view. ("toggle" doesn't bubble, hence the capture.)
document.addEventListener("toggle", (e) => {
  const items = e.target.matches("details.menu[open]") && e.target.querySelector(".menu-items");
  if (!items) return;
  items.style.transform = "";
  const overflow = 8 - items.getBoundingClientRect().left;
  if (overflow > 0) items.style.transform = `translateX(${overflow}px)`;
}, true);

// ================================================================
// NINJA PROFILE: everything every page knows about one Ninja, in one window
// ================================================================

let profileNinja = null; // the data shown

// A Ninja's name drawn as a link that opens their profile. Use uid when known, else the name.
function ninjaLink(name, uid) {
  const link = el("button", { class: "name-link", type: "button", title: "Open this Ninja's page", text: name || "" });
  link.addEventListener("click", (e) => {
    e.stopPropagation();
    openNinjaProfile({ uid, name });
  });
  return link;
}

function profileCard(title, children, emptyText) {
  const card = el("div", { class: "profile-card" }, [el("h3", { text: title })]);
  (children.length ? children : [el("div", { class: "muted", text: emptyText || "Nothing yet." })]).forEach((c) => card.appendChild(c));
  return card;
}

const shortDate = (value) => String(value || "").slice(0, 10);

async function openNinjaProfile({ uid, name }) {
  let ninja;
  try {
    if (!uid) uid = (await api("/api/ninjas/find?name=" + encodeURIComponent(name || ""))).uid;
    ninja = await api("/api/ninjas/" + encodeURIComponent(uid));
  } catch (error) {
    // e.g. a name on the Belts page for a child who was never on the roster
    await confirmDialog("No Ninja page", error.message);
    return;
  }
  profileNinja = ninja;
  hideBanner("profileError");
  document.getElementById("profileName").textContent = ninja.name;
  const enrolled = ninja.classes.length > 0;
  document.getElementById("profileSub").textContent =
    (ninja.belt ? `${ninja.belt} belt` : "No belt yet") + (enrolled ? "" : " · not enrolled in any class right now");

  // ---- What you can do
  const actions = document.getElementById("profileActions");
  actions.innerHTML = "";
  const action = (text, primary, fn, adminOnly = false) => {
    const b = el("button", { class: (primary ? "btn-primary" : "btn-secondary") + (adminOnly ? " admin-only" : ""), type: "button", text });
    b.addEventListener("click", () => { closeNinjaProfile(); fn(); });
    actions.appendChild(b);
  };
  const row = ninja.classes[0] ? { ...ninja.classes[0], name: ninja.name } : { name: ninja.name, ninja_uid: ninja.uid };
  action("Edit (name, parent, classes, belt)", false, () => openActiveModal(row), true);
  action("Record a belt-up", false, () => {
    openBeltModal(null);
    document.getElementById("bf_name").value = ninja.name;
    const old = (settings.belt_options || []).find((b) => b.toLowerCase() === String(ninja.belt || "").toLowerCase());
    if (old) document.getElementById("bf_old_belt").value = old;
  });
  if (ninja.owed) action("Give rewards", true, () => openGiveRewards(ninja.name, ninja.owed));
  action("Add a 3D print", false, () => openPrintModal(null, ninja.name));
  action("Print totem tag", false, () => generateTotemTagsByName([ninja.name], "activeImportBanner"));
  if (ninja.classes.some((c) => c.is_jr) || ninja.notes.length) action("JR notes", false, () => openJrNotes(ninja.name));

  // ---- What we know
  const body = document.getElementById("profileBody");
  body.innerHTML = "";

  const family = [];
  if (ninja.family) {
    const f = ninja.family;
    if (f.name) family.push(el("div", { class: "profile-big", text: f.name }));
    if (f.email) family.push(el("div", {}, [el("a", { href: "mailto:" + f.email, text: f.email })]));
    if (f.phone) family.push(el("div", {}, [el("a", { href: "tel:" + String(f.phone).replace(/[^\d+]/g, ""), text: f.phone })]));
    if (ninja.siblings.length) {
      const sibs = el("div", { class: "profile-line" }, [el("span", { class: "muted", text: "Brothers / sisters: " })]);
      ninja.siblings.forEach((s, i) => {
        if (i) sibs.appendChild(document.createTextNode(", "));
        sibs.appendChild(ninjaLink(s.name, s.uid));
      });
      family.push(sibs);
    }
  }
  ninja.leads.forEach((l) => family.push(el("div", { class: "muted profile-line",
    text: `Came from lead #${l.entry_number}` + (l.gbs_date ? ` (GBS ${l.gbs_date})` : "") })));
  body.appendChild(profileCard("Parent / family", family,
    isAdminNow() ? "No parent details yet. Press Edit to add them (importing from MyStudio fills them in too)." : "No parent details yet. An admin can add them."));

  const classes = el("div", { class: "sessions-cell" });
  sortSessions(ninja.classes).forEach((c) => classes.appendChild(sessionPill(c)));
  body.appendChild(profileCard("Classes", ninja.classes.length ? [classes] : [], "Not in any class right now."));

  const belts = ninja.belts.slice().reverse().map((b) => el("div", { class: "profile-line", text:
    (b.old_belt ? `${b.old_belt} → ${b.new_belt}` : `Started at ${b.new_belt}`) + `   ${shortDate(b.created_at)}` }));
  body.appendChild(profileCard("Belt history", belts));

  const owed = [];
  if (ninja.owed) {
    [["ninja_bucks", "Ninja Buck", "Ninja Bucks"], ["prints", "3D print", "3D prints"], ["certificates", "certificate", "certificates"],
      ["belts", "new belt to hand out", "new belts to hand out"]]
      .forEach(([key, one, many]) => {
        const n = ninja.owed[key + "_remaining"];
        const printed = key === "certificates" && ninja.owed.certificates_printed ? ` (${ninja.owed.certificates_printed} printed, ready to hand out)` : "";
        if (n) owed.push(el("div", { class: "profile-line" }, [el("b", { text: String(n) }), document.createTextNode(" " + (n === 1 ? one : many) + printed)]));
      });
  } else {
    owed.push(el("div", { class: "muted", text: ninja.levels ? "All caught up." : "No belt-ups yet." }));
  }
  body.appendChild(profileCard("Rewards owed", owed));

  const given = ninja.given.slice(0, 8).map((r) => el("div", { class: "profile-line",
    text: `${shortDate(r.date)}  ${r.amount} × ${r.reward_type}` + (r.details ? ` (${r.details})` : "") }));
  if (ninja.given.length > 8) given.push(el("div", { class: "muted", text: `and ${ninja.given.length - 8} more (Belts & Rewards → Rewards given)` }));
  body.appendChild(profileCard("Rewards given", given));

  // 3D prints: the ones waiting (with their place in the whole queue), printed ones to hand out,
  // then the last few handed out.
  const prints = [];
  ninja.prints.queued.forEach((p) => {
    const line = el("div", { class: "profile-print" + (p.position === 1 ? " print-next" : "") }, [
      el("div", {}, [el("b", { text: `#${p.position} in queue` }), document.createTextNode(`  ${printTitle(p)}`)]),
      el("div", { class: "muted", text: `promised ${p.promised_date}` + (p.waiting_days ? ` · waiting ${p.waiting_days} day${p.waiting_days === 1 ? "" : "s"}` : "") }),
      printModelCell(p, "profileError"),
    ]);
    const done = el("button", { class: "btn-secondary btn-small", type: "button", text: "✔ Printed" });
    done.addEventListener("click", () => openPrintedModal(p));
    line.appendChild(done);
    prints.push(line);
  });
  ninja.prints.to_give.forEach((p) => {
    const give = el("button", { class: "btn-primary btn-small", type: "button", text: "✓ Given" });
    give.addEventListener("click", () => givePrint(p, "profileError"));
    prints.push(el("div", { class: "profile-print" }, [
      el("div", {}, [el("b", { text: "Printed, to hand out" }), document.createTextNode(`  ${printTitle(p)}`)]),
      el("div", { class: "muted", text: `printed ${p.printed_date}` }),
      give,
    ]));
  });
  const printLine = (text) => prints.push(el("div", { class: "profile-line muted", text }));
  ninja.prints.for_sale.forEach((p) => printLine(`Not collected, for sale (${bucks(p.sale_price)})  ${printTitle(p)}`));
  ninja.prints.given.slice(0, 3).forEach((p) => printLine(`Handed out ${p.given_date}  ${printTitle(p)}`));
  ninja.prints.bought.slice(0, 3).forEach((p) => printLine(`Bought ${p.given_date} for ${bucks(p.sale_price)}  ${printTitle(p)}`));
  ninja.prints.sold.slice(0, 3).forEach((p) => printLine(`Not collected, sold to another Ninja ${p.given_date}  ${printTitle(p)}`));
  body.appendChild(profileCard("3D prints", prints, "No 3D prints queued. Use \"Add a 3D print\" when they pick one."));

  if (ninja.notes.length || ninja.classes.some((c) => c.is_jr)) {
    const notes = ninja.notes.slice(0, 3).map((n) => el("div", { class: "profile-line",
      text: `${shortDate(n.created_at)}  ${n.note}` + (n.author ? ` — ${n.author}` : "") }));
    body.appendChild(profileCard("JR skills", [jrSkillSummary(ninja.jr.summary, "Nothing yet. Notes and the checklist (JR notes button) fill this in.")]));
    body.appendChild(profileCard("JR notes (what they're working on)", notes));
  }

  document.getElementById("ninjaProfileOverlay").classList.add("open");
}

function closeNinjaProfile() {
  document.getElementById("ninjaProfileOverlay").classList.remove("open");
}
document.getElementById("profileClose").addEventListener("click", closeNinjaProfile);
document.getElementById("ninjaProfileOverlay").addEventListener("click", (e) => {
  if (e.target.id === "ninjaProfileOverlay") closeNinjaProfile(); // click outside the window
});

// ================================================================
// ACTIVE NINJAS
// ================================================================

// A drop-in class: the Ninja may come in on any day, so it isn't one of the weekdays.
// Saved as the class's day; js/lib/util.js has the same rule for the routes.
const DROP_IN = "Drop-in";
function isDropIn(day) {
  return /^drop[\s-]?ins?$/i.test(String(day || "").trim());
}

function populateActiveDayDropdown(select, selectedValue) {
  select.innerHTML = "";
  select.appendChild(el("option", { value: "", text: "-- Select --" }));
  (settings.schedule_days || []).forEach((day) => {
    const opt = el("option", { value: day, text: day });
    if (day === selectedValue) opt.setAttribute("selected", "selected");
    select.appendChild(opt);
  });
  const dropIn = el("option", { value: DROP_IN, text: "Drop-in (any day)" });
  if (isDropIn(selectedValue)) dropIn.setAttribute("selected", "selected");
  select.appendChild(dropIn);
}

// Pull a sortable "minutes since midnight" out of a slot like "4 PM - 5 PM"
// or "4:30pm". Slots with no recognizable time sort last.
function timeSlotSortKey(slot) {
  const m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(slot || "");
  if (!m) return 99999;
  let hour = parseInt(m[1], 10);
  const minute = m[2] ? parseInt(m[2], 10) : 0;
  let meridiem = (m[3] || "").toLowerCase();
  if (!meridiem) {
    // "4 - 5 PM" style: borrow AM/PM from later in the string.
    const later = /(am|pm)/i.exec(slot);
    meridiem = later ? later[1].toLowerCase() : "";
  }
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  return hour * 60 + minute;
}

function setActiveView(view) {
  activeView = view;
  document.getElementById("viewScheduleBtn").classList.toggle("active", view === "schedule");
  document.getElementById("viewListBtn").classList.toggle("active", view === "list");
  document.getElementById("activeSchedule").style.display = view === "schedule" ? "grid" : "none";
  document.getElementById("activeListWrap").style.display = view === "list" ? "block" : "none";
  document.getElementById("viewJrBtn").classList.toggle("active", view === "jr");
  document.getElementById("activeJr").style.display = view === "jr" ? "grid" : "none";
  if (view === "jr") loadJrView();
}

function personKey(name) {
  return String(name || "").trim().toLowerCase();
}

function sortSessions(sessions) {
  return sessions
    .slice()
    .sort((a, b) => dayIndex(a.day) - dayIndex(b.day) || timeSlotSortKey(a.time_slot) - timeSlotSortKey(b.time_slot));
}

// "Monday" -> "Mon"; anything that isn't a normal weekday is shown as typed.
function shortDay(day) {
  const d = String(day || "").trim();
  return /^(mon|tue|wed|thu|fri|sat|sun)/i.test(d) ? d.slice(0, 3) : d || "No day";
}

function sessionLabel(r) {
  if (isDropIn(r.day)) return r.time_slot ? `${DROP_IN} ${r.time_slot}` : DROP_IN;
  return `${shortDay(r.day)} ${r.time_slot || "no time"}`.trim();
}

// "Grace Lee · lee@x.com · 905-555-0101" for a class row (family details come with each row).
function parentLine(r) {
  return [r.family_name, r.family_email, r.family_phone].filter((v) => v && String(v).trim()).join(" · ");
}

// "Mon 4 PM" pill with the AI / JR badges.
function sessionPill(r) {
  const pill = el("span", { class: "session-pill" + (r.is_ai ? " ai" : "") + (r.is_jr ? " jr" : ""), text: sessionLabel(r) });
  if (r.is_ai) pill.appendChild(el("span", { class: "ai-badge", text: "AI" }));
  if (r.is_jr) pill.appendChild(el("span", { class: "jr-badge", text: "JR" }));
  return pill;
}

// Every Ninja's sessions, keyed by name - always from the full roster so a search
// doesn't hide the other classes a Ninja takes.
function groupSessionsByPerson(rows) {
  const byPerson = {};
  rows.forEach((r) => {
    const key = personKey(r.name);
    (byPerson[key] = byPerson[key] || []).push(r);
  });
  Object.keys(byPerson).forEach((key) => { byPerson[key] = sortSessions(byPerson[key]); });
  return byPerson;
}

function renderActiveSchedule(rows, allRows) {
  const container = document.getElementById("activeSchedule");
  container.innerHTML = "";

  const knownDays = settings.schedule_days || [];
  const sessionsByName = groupSessionsByPerson(allRows);
  const byDay = {};
  rows.forEach((row) => {
    const day = isDropIn(row.day) ? DROP_IN : row.day && row.day.trim() ? row.day.trim() : "Unscheduled";
    (byDay[day] = byDay[day] || []).push(row);
  });

  // Weekdays in Settings order that actually have Ninjas, then any
  // unexpected day text, then Drop-in, then Unscheduled last.
  const dayOrder = knownDays.filter((d) => byDay[d]);
  Object.keys(byDay).forEach((d) => {
    if (!dayOrder.includes(d) && d !== "Unscheduled" && d !== DROP_IN) dayOrder.push(d);
  });
  if (byDay[DROP_IN]) dayOrder.push(DROP_IN);
  if (byDay["Unscheduled"]) dayOrder.push("Unscheduled");

  dayOrder.forEach((day) => {
    const dayRows = byDay[day];
    const col = el("div", { class: "day-col" });

    const head = el("div", { class: "day-head" });
    // Day name and count on the first line, the buttons on their own line so all of them always fit.
    head.appendChild(el("span", { class: "day-name", text: day }));
    head.appendChild(el("span", { class: "day-count", title: `${dayRows.length} on ${day}`, text: String(dayRows.length) }));
    const dayActions = el("div", { class: "day-actions" });
    const dayTagBtn = el("button", { class: "day-tag-btn", title: `Print totem tags for ${day}`, text: "Print Tags" });
    dayTagBtn.addEventListener("click", () => {
      generateTotemTagsByName(uniqueNames(dayRows.map((r) => r.name)), "activeImportBanner");
    });
    dayActions.appendChild(dayTagBtn);
    const dayEmailBtn = el("button", { class: "day-tag-btn admin-only", title: `Email the parents of everyone on ${day}`, text: "Email" });
    dayEmailBtn.addEventListener("click", () => openEmailParents("day:" + day));
    dayActions.appendChild(dayEmailBtn);
    const dayMissedBtn = el("button", { class: "day-tag-btn admin-only", title: `Text or email the parents of Ninjas who missed a ${day} class`, text: "Missed" });
    dayMissedBtn.addEventListener("click", () => openEmailParents("missed", day));
    dayActions.appendChild(dayMissedBtn);
    head.appendChild(dayActions);
    col.appendChild(head);

    const bySlot = {};
    dayRows.forEach((row) => {
      const slot = row.time_slot && row.time_slot.trim() ? row.time_slot.trim() : (day === DROP_IN ? "Any day, any time" : "No time set");
      (bySlot[slot] = bySlot[slot] || []).push(row);
    });

    Object.keys(bySlot)
      .sort((a, b) => timeSlotSortKey(a) - timeSlotSortKey(b) || a.localeCompare(b))
      .forEach((slot) => {
        const block = el("div", { class: "slot-block" });
        block.appendChild(el("div", { class: "slot-time", text: slot }));

        // Artificial Intelligence sessions first, then JR, then alphabetical.
        bySlot[slot]
          .sort((a, b) => (b.is_ai - a.is_ai) || (b.is_jr - a.is_jr) || a.name.localeCompare(b.name))
          .forEach((row) => {
            const key = personKey(row.name);
            const chip = el("div", {
              class: "ninja-chip" + (row.is_ai ? " ai" : "") + (row.is_jr ? " jr" : ""), "data-person": key,
            });
            if (parentLine(row)) chip.title = "Parent: " + parentLine(row);
            const label = el("span", { class: "chip-name" });
            label.appendChild(ninjaLink(row.name, row.ninja_uid));
            if (row.is_ai) label.appendChild(el("span", { class: "ai-badge", text: "AI" }));
            if (row.is_jr) label.appendChild(el("span", { class: "jr-badge", text: "JR" }));

            // Spell out the Ninja's other classes right on the chip.
            const others = (sessionsByName[key] || []).filter((r) => r.id !== row.id);
            if (others.length) {
              label.appendChild(el("span", {
                class: "chip-also",
                text: "Also: " + others.map((r) => sessionLabel(r) + (r.is_ai ? " (AI)" : "") + (r.is_jr ? " (JR)" : "")).join(", "),
              }));
              // Hovering one chip highlights the same Ninja's other classes.
              chip.addEventListener("mouseenter", () => {
                container.querySelectorAll(".ninja-chip").forEach((c) => {
                  c.classList.toggle("same-person", c.dataset.person === key);
                });
              });
              chip.addEventListener("mouseleave", () => {
                container.querySelectorAll(".ninja-chip.same-person").forEach((c) => c.classList.remove("same-person"));
              });
            }
            chip.appendChild(label);

            const actions = el("span", { class: "chip-actions" });
            if (row.is_jr) {
              const notesBtn = el("button", { class: "btn-icon btn-edit", title: "JR notes: what they're working on", text: "\ud83d\udcdd" });
              notesBtn.addEventListener("click", () => openJrNotes(row.name));
              actions.appendChild(notesBtn);
            }
            const editBtn = el("button", { class: "btn-icon btn-edit admin-only", title: "Edit / move", text: "\u270e" });
            editBtn.addEventListener("click", () => openActiveModal(row));
            const delBtn = el("button", { class: "btn-icon admin-only", title: "Remove (admins only)", text: "\u2716" });
            delBtn.addEventListener("click", async () => {
              const message = others.length
                ? `Remove only ${row.name}'s ${sessionLabel(row)} class? Their other ${others.length} class${others.length === 1 ? "" : "es"} will stay.`
                : `Remove "${row.name}" from the active roster?`;
              const ok = await confirmDialog("Remove Entry", message);
              if (!ok) return;
              await api(`/api/active-ninjas/${row.id}`, { method: "DELETE" });
              loadActiveNinjas();
            });
            actions.appendChild(editBtn);
            actions.appendChild(delBtn);
            chip.appendChild(actions);

            block.appendChild(chip);
          });

        col.appendChild(block);
      });

    container.appendChild(col);
  });
}

// ---- Belts shared with the Belt-ups list (rules in js/lib/belt_match.js) ----

let beltQuestions = [];         // Belts-tab names that match more than one Active Ninja
let beltQuestionsShown = false; // the chooser opens by itself once; after "Later" only the banner shows

// Fills blank Active Ninja belts from the Belt-ups list and asks about names that could be several Ninjas.
async function syncActiveBelts(choices) {
  let result;
  try {
    result = await api("/api/active-ninjas/belt-matches", { method: "POST", body: JSON.stringify({ choices: choices || {} }) });
  } catch (error) {
    return; // the roster still shows; belts fill in next time
  }
  beltQuestions = result.questions;
  document.getElementById("activeBeltBanner").style.display = beltQuestions.length ? "flex" : "none";
  document.getElementById("activeBeltBannerText").textContent =
    `${beltQuestions.length} name${beltQuestions.length === 1 ? "" : "s"} in the Belt-ups list match more than one Ninja here. ` +
    "Choose who each belt belongs to.";
  if (result.filled.length) {
    showBanner(
      "activeImportBanner",
      "Belts updated from the Belt-ups list: " +
        result.filled.map((f) => (f.was ? `${f.name} (${f.was} \u2192 ${f.belt})` : `${f.name} (${f.belt})`)).join(", "),
      "success"
    );
  }
  if (beltQuestions.length && !beltQuestionsShown) openBeltMatchModal();
}

// ---- Ninjas with no belt yet: a banner, and one window to fill them all in ----

let missingBeltPeople = []; // [{uid, name, sessions}]

function showMissingBelts(allRows) {
  if (document.getElementById("activeSearch").value.trim()) return; // only judge the whole roster
  const byNinja = new Map();
  allRows.forEach((r) => {
    const key = r.ninja_uid || personKey(r.name);
    if (!byNinja.has(key)) byNinja.set(key, { uid: r.ninja_uid, name: r.name, belt: "", sessions: [] });
    const p = byNinja.get(key);
    p.sessions.push(r);
    if (r.belt) p.belt = r.belt;
  });
  missingBeltPeople = [...byNinja.values()].filter((p) => !p.belt && p.uid).sort((a, b) => a.name.localeCompare(b.name));
  const n = missingBeltPeople.length;
  document.getElementById("missingBeltBanner").style.display = n ? "flex" : "none";
  document.getElementById("missingBeltBannerText").textContent =
    `${n} Ninja${n === 1 ? " has" : "s have"} no belt yet (MyStudio's export doesn't include belts).`;
}

document.getElementById("missingBeltBtn").addEventListener("click", () => {
  hideBanner("beltFillError");
  const list = document.getElementById("beltFillList");
  list.innerHTML = "";
  const belts = (settings.belt_options || []).map((b) => formatBeltName(String(b).trim())).filter(Boolean);
  missingBeltPeople.forEach((p) => {
    const select = el("select");
    select.appendChild(el("option", { value: "", text: "-" }));
    belts.forEach((b) => select.appendChild(el("option", { value: b, text: b })));
    p.select = select;
    const sessions = el("span", { class: "sessions-cell" });
    sortSessions(p.sessions).forEach((r) => sessions.appendChild(sessionPill(r)));
    list.appendChild(el("div", { class: "review-row" }, [el("span", { class: "person-name", text: p.name }), select, sessions]));
  });
  document.getElementById("beltFillModalOverlay").classList.add("open");
});

document.getElementById("beltFillCancel").addEventListener("click", () => {
  document.getElementById("beltFillModalOverlay").classList.remove("open");
});

document.getElementById("beltFillSubmit").addEventListener("click", async () => {
  const picked = missingBeltPeople.filter((p) => p.select && p.select.value).map((p) => ({ uid: p.uid, belt: p.select.value }));
  if (!picked.length) {
    showBanner("beltFillError", "Pick a belt for at least one Ninja.", "error");
    return;
  }
  const btn = document.getElementById("beltFillSubmit");
  btn.disabled = true;
  try {
    const r = await api("/api/ninjas/belts", { method: "POST", body: JSON.stringify({ belts: picked }) });
    document.getElementById("beltFillModalOverlay").classList.remove("open");
    const saved = r.startingBelts + r.beltUps.length + r.beltsCorrected;
    showBanner("activeImportBanner", `${saved} belt${saved === 1 ? "" : "s"} saved.`, "success");
    loadActiveNinjas({ skipBeltSync: true });
  } catch (error) {
    showBanner("beltFillError", error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

function openBeltMatchModal() {
  beltQuestionsShown = true;
  hideBanner("beltMatchError");
  const list = document.getElementById("beltMatchList");
  list.innerHTML = "";
  beltQuestions.forEach((q, i) => {
    list.appendChild(el("div", { class: "review-head", text: `"${q.belt_name}" - ${q.belt} belt in the Belt-ups list` }));
    const options = el("div", { class: "review-list" });
    const choice = (value, text) =>
      el("label", { class: "review-row" }, [el("input", { type: "radio", name: "beltMatch" + i, value }), el("span", { text })]);
    q.candidates.forEach((c) => {
      options.appendChild(choice(c.name, c.belt ? `${c.name} (already ${c.belt} - keeps it)` : `${c.name} (no belt yet)`));
    });
    options.appendChild(choice("", "None of these"));
    list.appendChild(options);
  });
  document.getElementById("beltMatchModalOverlay").classList.add("open");
}

document.getElementById("activeBeltReviewBtn").addEventListener("click", openBeltMatchModal);

document.getElementById("beltMatchCancel").addEventListener("click", () => {
  document.getElementById("beltMatchModalOverlay").classList.remove("open");
});

document.getElementById("beltMatchSubmit").addEventListener("click", async () => {
  const choices = {};
  beltQuestions.forEach((q, i) => {
    const picked = document.querySelector(`#beltMatchList input[name="beltMatch${i}"]:checked`);
    if (picked) choices[q.belt_name] = picked.value;
  });
  if (!Object.keys(choices).length) {
    showBanner("beltMatchError", 'Pick a Ninja (or "None of these") for at least one name.', "error");
    return;
  }
  document.getElementById("beltMatchModalOverlay").classList.remove("open");
  await syncActiveBelts(choices);
  loadActiveNinjas({ skipBeltSync: true });
});

async function loadActiveNinjas(options) {
  if (!(options && options.skipBeltSync)) await syncActiveBelts();
  const search = document.getElementById("activeSearch").value;
  const rows = await api("/api/active-ninjas?q=" + encodeURIComponent(search));
  const allRows = search.trim() ? await api("/api/active-ninjas") : rows;
  activeRowsCache = rows;
  activeAllRowsCache = allRows;
  const tbody = document.querySelector("#activeTable tbody");
  tbody.innerHTML = "";

  const sessionsByName = groupSessionsByPerson(allRows);
  // List view: one row per Ninja (only those matching the search), sorted by name.
  const people = uniqueNames(rows.map((r) => r.name))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, sessions: sessionsByName[personKey(name)] || [] }));

  document.getElementById("activeEmpty").style.display = rows.length ? "none" : "block";
  document.getElementById("activeCountLabel").textContent = rows.length
    ? `${people.length} Ninja${people.length === 1 ? "" : "s"}, ${rows.length} class${rows.length === 1 ? "" : "es"} shown`
    : "";

  renderActiveSchedule(rows, allRows);
  setActiveView(activeView);
  showMissingBelts(allRows);

  const visibleIds = new Set(allRows.map((r) => r.id));
  activeSelected = new Set([...activeSelected].filter((id) => visibleIds.has(id)));

  people.forEach((person) => {
    const ids = person.sessions.map((r) => r.id);
    const tr = el("tr");

    const checkbox = el("input", { type: "checkbox" });
    checkbox.checked = ids.length > 0 && ids.every((id) => activeSelected.has(id));
    checkbox.addEventListener("change", () => {
      ids.forEach((id) => (checkbox.checked ? activeSelected.add(id) : activeSelected.delete(id)));
      updateActiveSelectionUI();
    });
    tr.appendChild(el("td", {}, [checkbox]));

    tr.appendChild(el("td", { class: "person-name" }, [ninjaLink(person.name, (person.sessions[0] || {}).ninja_uid)]));
    const first = person.sessions[0] || {};
    const parentCell = el("td", { class: "parent-cell" });
    if (first.family_name || first.family_email || first.family_phone) {
      parentCell.appendChild(el("span", { text: first.family_name || "" }));
      const contact = [first.family_email, first.family_phone].filter(Boolean).join(" · ");
      if (contact) parentCell.appendChild(el("span", { class: "muted", text: contact }));
    } else {
      parentCell.appendChild(el("span", { class: "belt-unknown", text: "—" }));
    }
    tr.appendChild(parentCell);
    const belt = (person.sessions.find((r) => r.belt) || {}).belt;
    tr.appendChild(belt ? el("td", { text: belt }) : el("td", { class: "belt-unknown", text: "\u2014" }));
    tr.appendChild(el("td", { class: "class-count", text: String(person.sessions.length) }));

    const sessionsCell = el("td", { class: "sessions-cell" });
    person.sessions.forEach((r) => sessionsCell.appendChild(sessionPill(r)));
    tr.appendChild(sessionsCell);

    const actionsCell = el("td", { class: "actions-cell" });

    const editBtn = el("button", { class: "btn-icon btn-edit admin-only", title: "Edit name / classes", text: "\u270e" });
    editBtn.addEventListener("click", () => openActiveModal(person.sessions[0]));
    actionsCell.appendChild(editBtn);

    const delBtn = el("button", { class: "btn-icon admin-only", title: "Remove (all classes, admins only)", text: "\u2716" });
    delBtn.addEventListener("click", async () => {
      const message = ids.length > 1
        ? `Remove "${person.name}" and all ${ids.length} of their classes from the active roster?`
        : `Remove "${person.name}" from the active roster?`;
      const ok = await confirmDialog("Remove Ninja", message);
      if (!ok) return;
      await api("/api/active-ninjas/bulk-delete", { method: "POST", body: JSON.stringify({ ids }) });
      ids.forEach((id) => activeSelected.delete(id));
      loadActiveNinjas();
    });
    actionsCell.appendChild(delBtn);

    tr.appendChild(actionsCell);
    tbody.appendChild(tr);
  });

  document.getElementById("activeSelectAll").checked =
    people.length > 0 && people.every((p) => p.sessions.every((r) => activeSelected.has(r.id)));

  updateActiveSelectionUI();
}

document.getElementById("viewScheduleBtn").addEventListener("click", () => setActiveView("schedule"));
document.getElementById("viewListBtn").addEventListener("click", () => setActiveView("list"));

function updateActiveSelectionUI() {
  const count = activeSelected.size;
  const ninjas = new Set(activeRowsCache.filter((r) => activeSelected.has(r.id)).map((r) => personKey(r.name))).size;
  document.getElementById("activeSelectionCount").textContent =
    count > 0 ? `${ninjas || count} Ninja${(ninjas || count) === 1 ? "" : "s"} selected` : "";
  document.getElementById("deleteSelectedActiveBtn").style.display =
    count > 0 ? "inline-block" : "none";
}

document.getElementById("activeSearch").addEventListener("input", () => loadActiveNinjas({ skipBeltSync: true }));

document.getElementById("activeSelectAll").addEventListener("change", (e) => {
  if (e.target.checked) {
    document.querySelectorAll("#activeTable tbody tr input[type=checkbox]").forEach((cb) => {
      cb.checked = true;
      cb.dispatchEvent(new Event("change"));
    });
  } else {
    activeSelected.clear();
    updateActiveSelectionUI();
    document.querySelectorAll("#activeTable tbody tr input[type=checkbox]").forEach((cb) => {
      cb.checked = false;
    });
  }
});

document.getElementById("deleteSelectedActiveBtn").addEventListener("click", async () => {
  const count = activeSelected.size;
  const ok = await confirmDialog(
    "Delete Selected",
    `Permanently remove the selected Ninjas (${count} class${count === 1 ? "" : "es"} in total) from the active roster? This cannot be undone.`
  );
  if (!ok) return;
  await api("/api/active-ninjas/bulk-delete", {
    method: "POST",
    body: JSON.stringify({ ids: [...activeSelected] }),
  });
  activeSelected.clear();
  loadActiveNinjas();
});

document.getElementById("deleteAllActiveBtn").addEventListener("click", async () => {
  const ok = await confirmDialog(
    "Delete ALL Active Ninjas",
    "This permanently deletes the entire active roster. This cannot be undone. Are you sure?"
  );
  if (!ok) return;
  const ok2 = await confirmDialog(
    "Are you REALLY sure?",
    "Last check - this deletes everything in the Ninjas pagele. Continue?"
  );
  if (!ok2) return;
  await api("/api/active-ninjas/bulk-delete", { method: "POST", body: JSON.stringify({ all: true }) });
  activeSelected.clear();
  loadActiveNinjas();
});

document.getElementById("printTotemTagsActiveBtn").addEventListener("click", () => {
  printTotemTagsForNames(
    activeRowsCache.filter((r) => activeSelected.has(r.id)).map((r) => r.name),
    activeRowsCache.map((r) => r.name),
    "activeImportBanner",
    "the Active Ninjas list"
  );
});

// A page of names and belts: the ticked Ninjas, or everyone currently shown.
document.getElementById("printBeltListActiveBtn").addEventListener("click", async () => {
  hideBanner("activeImportBanner");
  const picked = uniqueNames(activeRowsCache.filter((r) => activeSelected.has(r.id)).map((r) => r.name));
  const names = picked.length ? picked : uniqueNames(activeRowsCache.map((r) => r.name));
  if (!names.length) {
    showBanner("activeImportBanner", "There are no Ninjas to list.", "error");
    return;
  }
  try {
    const result = await api("/api/totem-tags/belt-sheet", { method: "POST", body: JSON.stringify({ names, standalone: true }) });
    openDownload(result);
    showBanner("activeImportBanner", `Belt list for ${result.count} Ninja${result.count === 1 ? "" : "s"} downloaded.`, "success");
  } catch (error) {
    showBanner("activeImportBanner", error.message, "error");
  }
});

// ---- Email parents (opens ready-made emails in Outlook on the web; js/lib/parent_email.js) ----

// Which Outlook opens the emails, remembered per computer. (The key was renamed when sending from
// the center's mailbox became the default, so every computer starts on it once.)
const EMAIL_OUTLOOK_KEY = "ninja.emailFrom";
function savedEmailChoice() {
  const choices = window.ninjaParentEmail.OUTLOOK_CHOICES;
  let choice = "";
  try { choice = localStorage.getItem(EMAIL_OUTLOOK_KEY) || ""; } catch (_) { /* storage blocked */ }
  return choices[choice] ? choice : window.ninjaParentEmail.DEFAULT_OUTLOOK;
}
const emailDraft = { subject: "", body: "", template: "blank", blanks: {} }; // blanks: "first day" (lowercase) -> what was typed
const emailMissed = { day: "", picked: new Set(), text: "" }; // the "missed a class" choice: class rows ticked
const emailOpened = new Set(); // which emails were opened while the window is up ("✓ Opened")

function emailDayOf(row) {
  return isDropIn(row.day) ? DROP_IN : String(row.day || "").trim();
}

// The choices in "Who", with the class rows each one covers.
function emailScopes() {
  const all = activeAllRowsCache;
  const scopes = [];
  const people = (rows) => new Set(rows.map((r) => r.ninja_uid || personKey(r.name))).size;
  const label = (text, rows) => `${text} (${plural(people(rows), "Ninja")})`;
  const ticked = all.filter((r) => activeSelected.has(r.id));
  if (ticked.length) scopes.push({ id: "ticked", label: label("Ticked Ninjas", ticked), rows: ticked });
  const search = document.getElementById("activeSearch").value.trim();
  if (search) scopes.push({ id: "shown", label: label(`Everyone shown for "${search}"`, activeRowsCache), rows: activeRowsCache });
  scopes.push({ id: "all", label: label("All active Ninjas", all), rows: all });
  const days = emailRosterDays();
  const missed = all.filter((r) => emailMissed.picked.has(r.id) && emailDayOf(r) === emailMissed.day);
  scopes.push({ id: "missed", label: "Ninjas who missed a class (tick who)", rows: missed, day: emailMissed.day, missed: true });
  days.forEach((day) => {
    const rows = all.filter((r) => emailDayOf(r) === day);
    scopes.push({ id: "day:" + day, label: label(day === DROP_IN ? "Drop-in Ninjas" : `Everyone on ${day}`, rows), rows, day });
  });
  return scopes;
}

// The templates under "Start from": the team's saved ones (Settings), else the built-in ones.
function emailTemplates() {
  return messageTemplates && Array.isArray(messageTemplates.templates) ? messageTemplates.templates : window.ninjaParentEmail.templatesFrom(null);
}
function emailMissedText() {
  return messageTemplates && messageTemplates.missed_text ? messageTemplates.missed_text : window.ninjaParentEmail.MISSED_TEXT;
}
function fillTemplatePicker() {
  const tmpl = document.getElementById("emailTemplate");
  tmpl.innerHTML = "";
  // Ones that use {camp}, {class code} or {nickname} are only offered on the Camps page.
  emailTemplates().filter((t) => !window.ninjaParentEmail.isCampTemplate(t)).forEach((t) => tmpl.appendChild(el("option", { value: t.id, text: t.label })));
  if (!emailTemplates().some((t) => t.id === emailDraft.template)) emailDraft.template = "blank";
  tmpl.value = emailDraft.template;
}

function emailRosterDays() {
  return [...new Set(activeAllRowsCache.map(emailDayOf).filter(Boolean))].sort((a, b) => dayIndex(a) - dayIndex(b) || a.localeCompare(b));
}

// The latest date that falls on `day` (today when today is that day), as yyyy-mm-dd.
function lastDateOn(day) {
  const names = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const want = names.indexOf(String(day || "").toLowerCase());
  const d = new Date();
  if (want >= 0) d.setDate(d.getDate() - ((d.getDay() - want + 7) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function setMissedDay(day) {
  if (day !== emailMissed.day) emailMissed.picked.clear();
  emailMissed.day = day;
  document.getElementById("emailMissedDay").value = day;
  emailDraft.blanks["class date"] = lastDateOn(day);
  document.getElementById("emailMissedDate").value = emailDraft.blanks["class date"];
}

// The Ninjas in the chosen class day, by time, to tick who did not come.
function renderMissedList() {
  const list = document.getElementById("emailMissedList");
  list.innerHTML = "";
  const rows = activeAllRowsCache.filter((r) => emailDayOf(r) === emailMissed.day)
    .sort((a, b) => timeSlotSortKey(a.time_slot) - timeSlotSortKey(b.time_slot) || a.name.localeCompare(b.name));
  if (!rows.length) list.appendChild(el("div", { class: "muted email-missed-empty", text: "Nobody has a class that day." }));
  let lastSlot = null;
  rows.forEach((r) => {
    const slot = String(r.time_slot || "").trim() || "No time set";
    if (slot !== lastSlot) list.appendChild(el("div", { class: "email-missed-slot", text: slot }));
    lastSlot = slot;
    const box = el("input", { type: "checkbox" });
    box.checked = emailMissed.picked.has(r.id);
    box.addEventListener("change", () => {
      if (box.checked) emailMissed.picked.add(r.id); else emailMissed.picked.delete(r.id);
      renderEmailLinks();
    });
    const contact = r.family_phone || r.family_email ? [r.family_name, r.family_phone].filter(Boolean).join(" \u00b7 ") : "no parent phone or email";
    list.appendChild(el("label", { class: "review-row email-missed-row" }, [box,
      el("span", { class: "person-name", text: r.name }), el("span", { class: "muted", text: contact })]));
  });
}

function openEmailParents(preferred, missedDay) {
  if (!isAdminNow()) return; // emailing and messaging parents is for admins
  const mail = window.ninjaParentEmail;
  const scopes = emailScopes();
  const who = document.getElementById("emailWho");
  who.innerHTML = "";
  scopes.forEach((sc) => who.appendChild(el("option", { value: sc.id, text: sc.label })));
  const pick = preferred || (scopes.some((sc) => sc.id === "ticked") ? "ticked" : scopes.some((sc) => sc.id === "shown") ? "shown" : "all");
  who.value = scopes.some((sc) => sc.id === pick) ? pick : "all";
  const dayPick = document.getElementById("emailMissedDay");
  dayPick.innerHTML = "";
  const days = emailRosterDays();
  days.forEach((d) => dayPick.appendChild(el("option", { value: d, text: d })));
  const todayName = new Date().toLocaleDateString("en-US", { weekday: "long" });
  const wantDay = missedDay || (days.includes(emailMissed.day) ? emailMissed.day : days.includes(todayName) ? todayName : days[0] || "");
  if (wantDay !== emailMissed.day || !emailDraft.blanks["class date"]) setMissedDay(wantDay);
  else dayPick.value = wantDay;
  document.getElementById("emailMissedDate").value = emailDraft.blanks["class date"] || "";
  if (!emailMissed.text) emailMissed.text = emailMissedText();
  document.getElementById("emailText").value = emailMissed.text;

  const tmpl = document.getElementById("emailTemplate");
  fillTemplatePicker();
  const outlook = document.getElementById("emailOutlook");
  if (!outlook.options.length) {
    Object.entries(mail.OUTLOOK_CHOICES).forEach(([id, c]) => outlook.appendChild(el("option", { value: id, text: c.label })));
  }
  outlook.value = savedEmailChoice();
  document.getElementById("emailSubject").value = emailDraft.subject;
  document.getElementById("emailBody").value = emailDraft.body;
  emailOpened.clear();
  hideBanner("emailBanner");
  document.getElementById("emailModalOverlay").classList.add("open");
  applyEmailScope();
}

// Show the parts of the window that fit "Who": the missed-class list and text, or the Bcc / each choice.
function applyEmailScope() {
  const missed = document.getElementById("emailWho").value === "missed";
  document.getElementById("emailMissedBox").style.display = missed ? "block" : "none";
  document.getElementById("emailModeField").style.display = missed ? "none" : "block";
  document.getElementById("emailSubjectLabel").textContent = missed ? "Email subject (for parents you press Email for)" : "Subject";
  if (missed) {
    // Start from the missed-class email unless something of their own is typed.
    const t = emailTemplates().find((x) => x.id === "missed");
    const own = emailDraft.body.trim() && !emailTemplates().some((x) => x.body === emailDraft.body);
    if (!own && emailDraft.template !== "missed") {
      emailDraft.template = "missed";
      document.getElementById("emailTemplate").value = "missed";
      document.getElementById("emailSubject").value = t.subject;
      document.getElementById("emailBody").value = t.body;
      saveEmailDraft();
    }
    renderMissedList();
  }
  renderEmailBlanks();
  renderEmailLinks();
}

function emailState() {
  const mail = window.ninjaParentEmail;
  const scope = emailScopes().find((sc) => sc.id === document.getElementById("emailWho").value) || { rows: [] };
  const { families, missing } = mail.emailRecipients(scope.rows);
  return {
    mail, scope, families, missing,
    choice: document.getElementById("emailOutlook").value,
    mode: (document.querySelector('input[name="emailMode"]:checked') || {}).value || "bcc",
    text: {
      subject: document.getElementById("emailSubject").value, body: document.getElementById("emailBody").value,
      day: scope.day || "", blanks: emailBlankValues(),
    },
  };
}

// A blank about a day or date ("[first day]", "[date]") gets a date picker; the rest a text box.
const emailBlankIsDate = (label) => /\b(day|date)\b/i.test(label);

function emailIsMissed() {
  return document.getElementById("emailWho").value === "missed";
}

function emailBlankLabels() {
  const texts = [document.getElementById("emailSubject").value, document.getElementById("emailBody").value];
  if (emailIsMissed()) texts.unshift(document.getElementById("emailText").value);
  return window.ninjaParentEmail.findBlanks(...texts);
}

// What goes into each blank: dates written out ("Thursday, December 24").
function emailBlankValues() {
  const values = {};
  emailBlankLabels().forEach((label) => {
    const raw = emailDraft.blanks[label.toLowerCase()] || "";
    values[label] = emailBlankIsDate(label) ? window.ninjaParentEmail.niceDate(raw) : raw;
  });
  return values;
}

// One box per [square bracket] in the subject / message. Rebuilt only when the list of blanks changes,
// so typing in a box keeps its place.
function renderEmailBlanks() {
  // The missed-class date has its own box at the top.
  const labels = emailBlankLabels().filter((l) => !(emailIsMissed() && l.toLowerCase() === "class date"));
  const box = document.getElementById("emailBlanks");
  const shown = [...box.querySelectorAll("input")].map((i) => i.dataset.label).join("\n");
  document.getElementById("emailBlanksField").style.display = labels.length ? "block" : "none";
  if (shown === labels.join("\n")) return;
  box.innerHTML = "";
  labels.forEach((label) => {
    const input = el("input", { type: emailBlankIsDate(label) ? "date" : "text", "data-label": label, placeholder: label });
    input.value = emailDraft.blanks[label.toLowerCase()] || "";
    input.addEventListener("input", () => {
      emailDraft.blanks[label.toLowerCase()] = input.value;
      renderEmailLinks();
    });
    box.appendChild(el("label", { class: "email-blank" }, [el("span", { text: label }), input]));
  });
}

// Copy the parents' addresses as the Outlook email opens, ready to paste into Bcc.
// Outlook on the web doesn't always fill in Bcc from a link, so opening an email also copies the
// center's record address: if Bcc is empty, staff click Bcc and paste it.
async function copyRecordBcc(bannerId) {
  const mail = window.ninjaParentEmail;
  try {
    await navigator.clipboard.writeText(mail.RECORD_BCC);
    showBanner(bannerId, `${mail.RECORD_BCC} goes in Bcc for our records. If Outlook left Bcc empty, click Bcc and press Ctrl+V (it's copied).`, "success");
  } catch (_) {
    showBanner(bannerId, `Check that ${mail.RECORD_BCC} is in Bcc before you press Send.`, "success");
  }
}

async function copyBccAddresses(emails, which) {
  try {
    await navigator.clipboard.writeText(emails.join("; "));
    showBanner("emailBanner", `${plural(emails.length, "address", "addresses")}${which} copied. In Outlook, click Bcc, then press Ctrl+V to paste them.`, "success");
  } catch (_) {
    showBanner("emailBanner", "Could not copy the addresses. Press Copy addresses, then paste them into Bcc in Outlook.", "error");
  }
}

// A link that opens the draft. Outlook opens in a new tab; the email app opens without one.
function emailOpenLink(href, text, key, choice, onOpen) {
  const a = el("a", { class: "btn-primary btn-small email-open", href, text: emailOpened.has(key) ? "\u2713 Opened" : text });
  if (choice !== "mailto") { a.target = "_blank"; a.rel = "noopener"; }
  if (emailOpened.has(key)) a.classList.add("opened");
  a.addEventListener("click", () => {
    if (onOpen) onOpen();
    emailOpened.add(key);
    a.textContent = "\u2713 Opened";
    a.classList.add("opened");
  });
  return a;
}

function renderEmailLinks() {
  const { mail, families, missing, choice, mode, text } = emailState();
  const box = document.getElementById("emailLinks");
  box.innerHTML = "";
  const missedBox = document.getElementById("emailMissedLinks");
  missedBox.innerHTML = "";
  if (emailIsMissed()) return renderMissedLinks(missedBox);
  const emailCount = families.reduce((n, f) => n + f.emails.length, 0);
  const ninjaCount = families.reduce((n, f) => n + f.ninjas.length, 0);
  document.getElementById("emailWhoSummary").textContent = families.length
    ? `${plural(families.length, "family", "families")} to email (${plural(ninjaCount, "Ninja")}, ${plural(emailCount, "address", "addresses")}).`
    : "Nobody here has a parent email yet.";

  const missingBox = document.getElementById("emailMissingBox");
  missingBox.style.display = missing.length ? "block" : "none";
  document.getElementById("emailMissingSummary").textContent = `${plural(missing.length, "Ninja")} with no parent email - not included`;
  const missingList = document.getElementById("emailMissingList");
  missingList.innerHTML = "";
  missing.forEach((m) => {
    const row = el("div", { class: "email-missing-row" }, [ninjaLink(m.name, m.uid)]);
    if (m.parentName) row.appendChild(el("span", { class: "muted", text: " parent: " + m.parentName }));
    missingList.appendChild(row);
  });
  if (!families.length) return;

  const unfilled = Object.entries(text.blanks).filter(([, v]) => !String(v).trim()).map(([k]) => k);
  if (unfilled.length) {
    box.appendChild(el("p", { class: "email-warning", text: `Still to fill in: ${unfilled.join(", ")}. Until you do, the email will say [${unfilled[0]}].` }));
  }

  if (mode === "bcc") {
    const batches = mail.groupEmailLinks(choice, families, text);
    if (choice !== "mailto") {
      box.appendChild(el("p", { class: "email-steps" }, [
        document.createTextNode("Pressing the button opens the email in Outlook "),
        el("b", { text: "and copies the parents' addresses" }),
        document.createTextNode(". In Outlook, click "), el("b", { text: "Bcc" }),
        document.createTextNode(" and press "), el("b", { text: "Ctrl+V" }),
        document.createTextNode(" to paste them, then "), el("b", { text: "Send" }), document.createTextNode("."),
      ]));
    }
    if (batches.length > 1) {
      box.appendChild(el("p", { class: "muted", text: `That is a lot of parents for one email, so it is split into ${batches.length} emails. Open and send each one.` }));
    }
    batches.forEach((b, i) => {
      const label = batches.length > 1 ? `Open email ${i + 1} of ${batches.length} (${plural(b.emails.length, "parent")})` : `Open email in Outlook (${plural(b.emails.length, "parent")})`;
      const copy = choice === "mailto" ? null : () => copyBccAddresses(b.bcc, batches.length > 1 ? ` for email ${i + 1}` : "");
      const link = choice === "mailto" ? b.link : mail.composeLink(choice, { subject: b.subject, body: b.body });
      box.appendChild(el("div", { class: "email-batch" }, [emailOpenLink(link, choice === "mailto" ? label.replace(" in Outlook", "") : label, "bcc" + i, choice, copy)]));
    });
    if (batches.some((b) => b.link.length > mail.MAX_LINK_LENGTH)) {
      box.appendChild(el("p", { class: "muted", text: "The message is very long. If Outlook cuts it off, press Copy message and paste it into the email." }));
    }
    return;
  }

  // One email per family, opened one at a time (browsers block opening many tabs at once).
  const left = families.filter((f) => !emailOpened.has("f:" + f.key)).length;
  const next = el("button", { class: "btn-primary btn-small", type: "button", text: left ? `Open next (${left} left)` : "All opened" });
  if (!left) next.disabled = true;
  next.addEventListener("click", () => {
    const link = box.querySelector(".email-family .email-open:not(.opened)");
    if (link) link.click();
    renderEmailLinks();
  });
  box.appendChild(el("div", { class: "email-batch" }, [next,
    el("span", { class: "muted", text: " Each opens one parent's email in a new tab. Send it, come back, press Open next." })]));
  const list = el("div", { class: "review-list email-family-list" });
  families.forEach((f) => {
    const { link } = mail.familyEmailLink(choice, f, text);
    const who = el("div", { class: "email-who" }, [
      el("b", { text: f.parentName || f.emails[0] }),
      el("span", { class: "muted", text: " " + f.emails.join(", ") }),
      el("div", { class: "muted", text: f.ninjas.map((n) => n.name).join(", ") + (f.days.length ? " \u00b7 " + f.days.join(", ") : "") }),
    ]);
    const a = emailOpenLink(link, "Open email", "f:" + f.key, choice, choice === "mailto" ? null : () => copyRecordBcc("emailBanner"));
    a.addEventListener("click", () => setTimeout(renderEmailLinks, 0));
    list.appendChild(el("div", { class: "email-family" }, [who, a]));
  });
  box.appendChild(list);
}

// Missed a class: one text per family to paste into the CRM (phone number shown), with email as the backup.
function renderMissedLinks(box) {
  const { mail, scope, choice, text } = emailState();
  document.getElementById("emailMissingBox").style.display = "none";
  const families = mail.familyRecipients(scope.rows);
  document.getElementById("emailWhoSummary").textContent = families.length
    ? `${plural(families.length, "parent")} to let know.`
    : "Tick the Ninjas who did not come.";
  if (!families.length) return;
  const unfilled = Object.entries(text.blanks).filter(([, v]) => !String(v).trim()).map(([k]) => k);
  if (unfilled.length) box.appendChild(el("p", { class: "email-warning", text: `Still to fill in: ${unfilled.join(", ")}.` }));
  box.appendChild(el("p", { class: "email-steps", text: "For each parent: press Copy text, open their conversation in the CRM (Copy number helps you find it), paste and send. No phone number? Use Email instead." }));
  const message = document.getElementById("emailText").value;
  const list = el("div", { class: "email-family-list" });
  families.forEach((f) => {
    const sms = mail.familyText(f, message, text);
    const head = el("div", { class: "email-who" }, [
      el("b", { text: f.parentName || f.ninjas.map((n) => n.name).join(", ") }),
      f.phones.length ? el("span", { class: "email-phone", text: " " + f.phones.join(", ") }) : el("span", { class: "email-warning", text: " no phone number" }),
      el("div", { class: "muted", text: f.ninjas.map((n) => n.name).join(", ") + (f.times.length ? " \u00b7 " + f.times.join(", ") : "") }),
    ]);
    const preview = el("div", { class: "email-text-preview", text: sms });
    const buttons = el("div", { class: "email-text-actions" });
    const copied = emailOpened.has("t:" + f.key);
    const copyBtn = el("button", { class: "btn-primary btn-small" + (copied ? " opened" : ""), type: "button", text: copied ? "\u2713 Copied" : "Copy text" });
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(sms);
        emailOpened.add("t:" + f.key);
        copyBtn.textContent = "\u2713 Copied";
        copyBtn.classList.add("opened");
        showBanner("emailBanner", `Text for ${f.parentName || "this parent"} copied. Paste it into their conversation in the CRM.`, "success");
      } catch (_) {
        showBanner("emailBanner", "This browser would not copy. Select the text in the grey box and press Ctrl+C instead.", "error");
      }
    });
    buttons.appendChild(copyBtn);
    if (f.phones.length) {
      const numBtn = el("button", { class: "btn-secondary btn-small", type: "button", text: "Copy number" });
      numBtn.addEventListener("click", () => copyText(f.phones[0], "The phone number"));
      buttons.appendChild(numBtn);
    }
    if (f.emails.length) {
      const { link } = mail.familyEmailLink(choice, f, text);
      const a = emailOpenLink(link, "Email", "e:" + f.key, choice, choice === "mailto" ? null : () => copyRecordBcc("emailBanner"));
      a.className = "btn-secondary btn-small email-open" + (emailOpened.has("e:" + f.key) ? " opened" : "");
      buttons.appendChild(a);
    }
    if (!f.phones.length && !f.emails.length) buttons.appendChild(el("span", { class: "email-warning", text: "No phone or email - add them in their Edit window." }));
    list.appendChild(el("div", { class: "email-text-family" }, [head, preview, buttons]));
  });
  box.appendChild(list);
}

function saveEmailDraft() {
  emailDraft.subject = document.getElementById("emailSubject").value;
  emailDraft.body = document.getElementById("emailBody").value;
}

document.getElementById("emailParentsBtn").addEventListener("click", () => openEmailParents());
document.getElementById("emailModalClose").addEventListener("click", () => {
  saveEmailDraft();
  document.getElementById("emailModalOverlay").classList.remove("open");
});
["emailSubject", "emailBody"].forEach((id) => document.getElementById(id).addEventListener("input", () => {
  saveEmailDraft();
  renderEmailBlanks();
  renderEmailLinks();
}));
document.getElementById("emailWho").addEventListener("change", () => { emailOpened.clear(); applyEmailScope(); });
document.getElementById("emailMissedDay").addEventListener("change", (e) => {
  setMissedDay(e.target.value);
  emailOpened.clear();
  renderMissedList();
  renderEmailLinks();
});
document.getElementById("emailMissedDate").addEventListener("input", (e) => {
  emailDraft.blanks["class date"] = e.target.value;
  renderEmailLinks();
});
document.getElementById("emailText").addEventListener("input", (e) => {
  emailMissed.text = e.target.value;
  renderEmailBlanks();
  renderEmailLinks();
});
document.querySelectorAll('input[name="emailMode"]').forEach((r) => r.addEventListener("change", renderEmailLinks));
document.getElementById("emailOutlook").addEventListener("change", (e) => {
  try { localStorage.setItem(EMAIL_OUTLOOK_KEY, e.target.value); } catch (_) { /* storage blocked */ }
  renderEmailLinks();
});
document.getElementById("emailTemplate").addEventListener("change", async (e) => {
  const t = emailTemplates().find((x) => x.id === e.target.value);
  const typed = document.getElementById("emailSubject").value.trim() || document.getElementById("emailBody").value.trim();
  if (typed && !(await confirmDialog("Replace your message?", `Replace the subject and message with "${t.label}"?`))) {
    e.target.value = emailDraft.template;
    return;
  }
  emailDraft.template = t.id;
  document.getElementById("emailSubject").value = t.subject;
  document.getElementById("emailBody").value = t.body;
  saveEmailDraft();
  renderEmailBlanks();
  renderEmailLinks();
});
// Clicking a Ninja with no parent email opens their page, so close this window first.
document.getElementById("emailMissingList").addEventListener("click", (e) => {
  if (e.target.closest(".name-link")) document.getElementById("emailModalOverlay").classList.remove("open");
});

// Admins: keep what is in the window as a template for everyone (same id = replace that template).
document.getElementById("emailSaveTemplateBtn").addEventListener("click", () => {
  const current = emailTemplates().find((t) => t.id === emailDraft.template && t.id !== "blank");
  const row = document.getElementById("emailSaveTemplateRow");
  row.hidden = false;
  const name = document.getElementById("emailSaveTemplateName");
  name.value = current ? current.label : "";
  name.focus();
});
document.getElementById("emailSaveTemplateCancel").addEventListener("click", () => {
  document.getElementById("emailSaveTemplateRow").hidden = true;
});
document.getElementById("emailSaveTemplateOk").addEventListener("click", async () => {
  const label = document.getElementById("emailSaveTemplateName").value.trim();
  if (!label) return showBanner("emailBanner", "Give the template a name.", "error");
  const list = emailTemplates().filter((t) => t.id !== "blank");
  const same = list.find((t) => t.label.toLowerCase() === label.toLowerCase());
  if (same && !(await confirmDialog("Replace template?", `There is already a template called "${same.label}". Replace it with this subject and message?`))) return;
  const entry = { id: same ? same.id : "", label, subject: document.getElementById("emailSubject").value, body: document.getElementById("emailBody").value };
  const templates = same ? list.map((t) => (t === same ? entry : t)) : [...list, entry];
  try {
    messageTemplates = await api("/api/message-templates", { method: "PUT", body: JSON.stringify({ templates, missed_text: emailMissedText() }) });
    const saved = messageTemplates.templates.find((t) => t.label === label);
    emailDraft.template = saved ? saved.id : emailDraft.template;
    fillTemplatePicker();
    renderTemplateEditor(true);
    document.getElementById("emailSaveTemplateRow").hidden = true;
    showBanner("emailBanner", `Saved as "${label}" under Start from, for the whole team.`, "success");
  } catch (error) {
    showBanner("emailBanner", error.message, "error");
  }
});

async function copyText(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    showBanner("emailBanner", `${what} copied - paste it into Outlook.`, "success");
  } catch (_) {
    showBanner("emailBanner", "This browser would not copy. Select the text and press Ctrl+C instead.", "error");
  }
}
document.getElementById("emailCopyAddresses").addEventListener("click", () => {
  const { families } = emailState();
  const parents = [...new Set(families.flatMap((f) => f.emails))];
  if (!parents.length) return showBanner("emailBanner", "There are no addresses to copy.", "error");
  const addresses = window.ninjaParentEmail.withRecord(parents); // + the center's record address
  copyText(addresses.join("; "), plural(addresses.length, "address", "addresses"));
});
document.getElementById("emailCopyMessage").addEventListener("click", () => {
  const { mail, text } = emailState();
  copyText(mail.fillTemplate(mail.fillBlanks(text.body, text.blanks), null, { day: text.day }), "The message");
});

// ---- Import CSV (Active Ninjas) ----

document.getElementById("importActiveBtn").addEventListener("click", () => {
  document.getElementById("importActiveFile").click();
});

document.getElementById("importActiveFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  hideBanner("activeImportBanner");

  try {
    const result = await apiUpload("/api/active-ninjas/import", file);
    if (result.preview) {
      openRosterReview(result);
      return;
    }
    showImportResult("activeImportBanner", result, "imported");
    if (result.successCount > 0) loadActiveNinjas();
  } catch (error) {
    showBanner("activeImportBanner", error.message, "error");
  } finally {
    e.target.value = "";
  }
});

// ---- Review window for a MyStudio "All classes schedule" or participants export ----
// Nothing changes until the button is pressed, and only the ticked items are applied:
//  - new Ninjas (with their parent from the file, and the lead they came from),
//  - for Ninjas already here: classes added / gone, JR or AI marks, new parent details,
//  - Ninjas not in the file at all: their classes can be removed (their history is kept).

let rosterReview = { people: [], updates: [], missing: [] };

function familyText(f) {
  return f ? [f.name, f.email, f.phone].filter((v) => v && String(v).trim()).join(" · ") : "";
}

// A small ticked/unticked item inside a row: [x] content
function reviewToggle(content, checked) {
  const box = el("input", { type: "checkbox" });
  box.checked = checked;
  box.addEventListener("change", updateRosterReviewUI);
  const label = el("label", { class: "review-change" }, [box]);
  (Array.isArray(content) ? content : [content]).forEach((c) => label.appendChild(c));
  return { label, box };
}

function rosterReviewRow(person, checked) {
  const checkbox = el("input", { type: "checkbox" });
  checkbox.checked = checked;
  checkbox.addEventListener("change", updateRosterReviewUI);
  person.checkbox = checkbox;

  const name = el("span", { class: "person-name", text: person.name });
  if (person.lead) {
    name.appendChild(el("span", {
      class: "lead-badge",
      title: `Lead #${person.lead.entry_number} (${person.lead.ninja_name}) will show as enrolled`,
      text: `Lead #${person.lead.entry_number}`,
    }));
  }
  if (person.similar_to) {
    name.appendChild(el("span", { class: "muted review-similar", text: `already here as "${person.similar_to}"?` }));
  }
  if (familyText(person.family)) name.appendChild(el("span", { class: "review-family", text: "Parent: " + familyText(person.family) }));
  if (person.belt) name.appendChild(el("span", { class: "review-family", text: `${person.belt} belt (starting belt)` }));
  const sessions = el("span", { class: "sessions-cell" });
  person.sessions.forEach((r) => sessions.appendChild(sessionPill(r)));
  return el("label", { class: "review-row" }, [checkbox, name, sessions]);
}

// "Possibly already here": either a new Ninja, or the Ninja already on the roster (then their
// parent details are saved so the next import recognises them, plus any class changes).
function rosterSimilarRow(person) {
  const name = el("span", { class: "person-name", text: person.name });
  if (familyText(person.family)) name.appendChild(el("span", { class: "review-family", text: "Parent: " + familyText(person.family) }));
  const sessions = el("span", { class: "sessions-cell" });
  person.sessions.forEach((r) => sessions.appendChild(sessionPill(r)));
  name.appendChild(sessions);

  const choices = el("span", { class: "review-changes review-choices" });
  if (person.same_as) {
    const same = reviewToggle(el("span", { text: `Same Ninja as "${person.similar_to}": save the parent details and class changes` }), false);
    person.sameBox = same.box;
    choices.appendChild(same.label);
  }
  const asNew = reviewToggle(el("span", { text: "A different child: add as a new Ninja" }), false);
  person.checkbox = asNew.box;
  choices.appendChild(asNew.label);
  if (person.sameBox) {
    // One or the other.
    const same = person.sameBox;
    asNew.box.addEventListener("change", () => { if (asNew.box.checked) same.checked = false; updateRosterReviewUI(); });
    same.addEventListener("change", () => { if (same.checked) asNew.box.checked = false; updateRosterReviewUI(); });
  }
  return el("div", { class: "review-row" }, [name, choices]);
}

function rosterUpdateRow(update) {
  const name = el("span", { class: "person-name", text: update.name });
  if (update.file_name) name.appendChild(el("span", { class: "muted review-similar", text: `"${update.file_name}" in the file` }));
  if (update.status) name.appendChild(el("span", { class: "muted review-similar", text: `${update.status} in MyStudio: tick their classes to take them off the roster` }));

  const changes = el("span", { class: "review-changes" });
  if (update.file_name) {
    const t = reviewToggle(el("span", { text: `Rename to ${update.file_name}` }), false);
    update.renameBox = t.box;
    changes.appendChild(t.label);
  }
  update.add.forEach((s) => {
    const pill = sessionPill(s);
    pill.classList.add("adding");
    pill.prepend("+ ");
    pill.title = "New class in this file - add it";
    const t = reviewToggle(pill, true);
    s.box = t.box;
    changes.appendChild(t.label);
  });
  update.remove.forEach((s) => {
    const pill = sessionPill(s);
    pill.classList.add("removing");
    pill.title = update.status ? `${update.status} in MyStudio - remove this class` : "Not in this file - remove this class";
    const t = reviewToggle(pill, !!s.suggested);
    s.box = t.box;
    changes.appendChild(t.label);
  });
  update.marks.forEach((m) => {
    const what = [m.set_jr ? "JR" : "", m.set_ai ? "AI" : ""].filter(Boolean).join(" + ");
    const t = reviewToggle(el("span", { text: `Mark ${sessionLabel(m)} as ${what}` }), true);
    m.box = t.box;
    changes.appendChild(t.label);
  });
  if (update.family) {
    const t = reviewToggle(el("span", { text: "Parent: " + update.family.note }), true);
    update.familyBox = t.box;
    changes.appendChild(t.label);
  }
  const belt = beltChangeView(update.belt);
  if (belt) {
    if (belt.checkable) {
      const t = reviewToggle(el("span", { class: "belt-change " + update.belt.kind, text: belt.text }), belt.checked);
      update.beltBox = t.box;
      changes.appendChild(t.label);
    } else {
      changes.appendChild(el("span", { class: "muted", text: belt.text }));
    }
  }
  return el("div", { class: "review-row" }, [name, changes]);
}

// How a belt difference from the file is shown in the review window.
function beltChangeView(b) {
  if (!b) return null;
  if (b.kind === "up") {
    return { checkable: true, checked: true, text: `Belted up: ${b.from} \u2192 ${b.to} (+${b.levels} level${b.levels === 1 ? "" : "s"}, recorded on the Belt-ups list)` };
  }
  if (b.kind === "start") return { checkable: true, checked: true, text: `Belt: ${b.to} (first belt on file, no rewards)` };
  if (b.kind === "set") return { checkable: true, checked: true, text: `Belt: ${b.from} \u2192 ${b.to}` };
  if (b.kind === "lower") return { checkable: true, checked: false, text: `File says ${b.to}, here ${b.from} (lower - check before ticking)` };
  return { checkable: false, text: `Rank "${b.rank}" isn't a belt in Settings` };
}

function rosterMissingRow(person) {
  const checkbox = el("input", { type: "checkbox" });
  checkbox.addEventListener("change", updateRosterReviewUI);
  person.checkbox = checkbox;
  const sessions = el("span", { class: "sessions-cell" });
  person.sessions.forEach((r) => sessions.appendChild(sessionPill(r)));
  return el("label", { class: "review-row" }, [checkbox, el("span", { class: "person-name", text: person.name }), sessions]);
}

/** What would be sent if the button were pressed now. */
function rosterChoices() {
  const people = rosterReview.people.filter((p) => p.checkbox.checked)
    .map((p) => ({ name: p.name, family: p.family, lead: p.lead, belt: p.belt || "", sessions: p.sessions }));
  const familyOf = (f) => ({ name: f.name, email: f.email, phone: f.phone });
  const sessionOf = (s) => ({ day: s.day, time_slot: s.time_slot, is_ai: s.is_ai, is_jr: s.is_jr, notes: s.notes });
  const updates = rosterReview.updates.map((u) => ({
    uid: u.uid,
    rename: u.renameBox && u.renameBox.checked ? u.file_name : "",
    add: u.add.filter((s) => s.box.checked).map(sessionOf),
    remove: u.remove.filter((s) => s.box.checked).map((s) => ({ id: s.id })),
    marks: u.marks.filter((m) => m.box.checked).map((m) => ({ id: m.id, set_jr: m.set_jr, set_ai: m.set_ai })),
    family: u.family && u.familyBox.checked ? familyOf(u.family) : null,
    belt: u.beltBox && u.beltBox.checked ? { to: u.belt.to } : null,
  })).filter((u) => u.rename || u.add.length || u.remove.length || u.marks.length || u.family || u.belt);
  // "Same Ninja as ...": everything the file says about them (removals only where suggested).
  const linked = rosterReview.people.filter((p) => p.sameBox && p.sameBox.checked).map((p) => p.same_as);
  linked.forEach((u) => updates.push({
    uid: u.uid,
    add: u.add.map(sessionOf),
    remove: u.remove.filter((s) => s.suggested).map((s) => ({ id: s.id })),
    marks: u.marks.map((m) => ({ id: m.id, set_jr: m.set_jr, set_ai: m.set_ai })),
    family: u.family ? familyOf(u.family) : null,
    belt: u.belt && ["up", "start", "set"].includes(u.belt.kind) ? { to: u.belt.to } : null,
  }));
  const keep = new Set(linked.map((u) => u.uid)); // they are in the file after all
  const missing = rosterReview.missing.filter((m) => m.checkbox.checked && !keep.has(m.uid)).map((m) => m.uid);
  return { people, updates, missing };
}

const plural = (n, word, many) => `${n} ${n === 1 ? word : many || word + "s"}`;

function updateRosterReviewUI() {
  const { people, updates, missing } = rosterChoices();
  const fresh = rosterReview.people.filter((p) => !p.similar_to);
  document.getElementById("rosterSelectAll").checked = fresh.length > 0 && fresh.every((p) => p.checkbox.checked);
  const parts = [];
  if (people.length) parts.push(`add ${plural(people.length, "Ninja")}`);
  if (updates.length) parts.push(`update ${updates.length}`);
  if (missing.length) parts.push(`take ${missing.length} off`);
  const btn = document.getElementById("rosterSubmit");
  btn.textContent = parts.length ? parts.join(", ").replace(/^./, (c) => c.toUpperCase()) : "Apply";
  btn.disabled = !parts.length;
}

let rosterBanner = "activeImportBanner"; // where the result is shown (Active Ninjas or Belts tab)

function openRosterReview(result, bannerId) {
  rosterBanner = bannerId || "activeImportBanner";
  hideBanner("rosterError");
  rosterReview = { people: result.people || [], updates: result.updates || [], missing: result.missing || [] };
  const fresh = rosterReview.people.filter((p) => !p.similar_to);
  const similar = rosterReview.people.filter((p) => p.similar_to);
  const existing = result.alreadyThere || [];
  const inFile = rosterReview.people.length + rosterReview.updates.length + existing.length;

  const leftOut = result.leftOut || []; // participants export: membership over and not on the roster
  const notFound = result.notFound || [];
  const notFoundText = notFound.length
    ? ` ${plural(notFound.length, "name")} in the file ${notFound.length === 1 ? "isn't a Ninja" : "aren't Ninjas"} here and ${notFound.length === 1 ? "was" : "were"} left out: ${notFound.join(", ")}.`
    : "";
  if (!rosterReview.people.length && !rosterReview.updates.length && !rosterReview.missing.length) {
    showBanner(
      rosterBanner,
      result.kind === "ranks"
        ? `No belt changes - all ${plural(existing.length, "Ninja")} found in that file already have that belt.${notFoundText}`
        : result.kind === "participants"
          ? `Nothing to change - ${plural(existing.length, "current Ninja")} in that file already match${existing.length === 1 ? "es" : ""} the roster${leftOut.length ? `, and ${leftOut.length} whose membership is over ${leftOut.length === 1 ? "was" : "were"} left out` : ""}.`
          : `Everything matches - all ${plural(existing.length, "Ninja")} in that file are already on the roster with the same classes and belts.`,
      "success"
    );
    return;
  }

  document.getElementById("rosterSummary").textContent = result.kind === "ranks"
    ? `${plural(inFile, "Ninja")} found in this belt list. Higher belts are recorded as belt-ups on the Belt-ups list (rewards follow).${notFoundText} Nothing changes until you press the button.`
    : result.kind === "participants"
    ? `${plural(inFile, "student")} to check in this participants list. It has no class times, so new Ninjas go under "Unscheduled" until you import the class schedule. Higher belts are recorded as belt-ups (rewards follow). Nothing changes until you press the button.`
    : `${plural(inFile, "Ninja")} in this file` + (result.days && result.days.length ? ` (${result.days.join(", ")})` : "") +
      ". Ninjas are matched by name and by parent email/phone. Nothing changes until you press the button.";

  const fill = (listId, sectionId, titleId, items, title, makeRow) => {
    const list = document.getElementById(listId);
    list.innerHTML = "";
    items.forEach((item) => list.appendChild(makeRow(item)));
    document.getElementById(titleId).textContent = `${title} (${items.length})`;
    document.getElementById(sectionId).style.display = items.length ? "block" : "none";
  };
  fill("rosterNewList", "rosterNewSection", "rosterNewTitle", fresh, "New Ninjas", (p) => rosterReviewRow(p, true));
  fill("rosterSimilarList", "rosterSimilarSection", "rosterSimilarTitle", similar, "Possibly already here", rosterSimilarRow);
  fill("rosterUpdateList", "rosterUpdateSection", "rosterUpdateTitle", rosterReview.updates,
    result.kind === "ranks" ? "Belt changes" : "Changes for Ninjas already here", rosterUpdateRow);
  fill("rosterMissingList", "rosterMissingSection", "rosterMissingTitle", rosterReview.missing, "Not in this file", rosterMissingRow);

  document.getElementById("rosterExistingTitle").textContent = `Already up to date (${existing.length})`;
  document.getElementById("rosterExistingList").textContent = existing.join(", ");
  document.getElementById("rosterExistingSection").style.display = existing.length ? "block" : "none";

  document.getElementById("rosterLeftOutTitle").textContent = `Membership over, left out (${leftOut.length})`;
  document.getElementById("rosterLeftOutList").textContent = leftOut.join(", ");
  document.getElementById("rosterLeftOutSection").style.display = leftOut.length ? "block" : "none";

  updateRosterReviewUI();
  document.getElementById("rosterModalOverlay").classList.add("open");
}

document.getElementById("rosterSelectAll").addEventListener("change", (e) => {
  rosterReview.people.filter((p) => !p.similar_to).forEach((p) => { p.checkbox.checked = e.target.checked; });
  updateRosterReviewUI();
});

document.getElementById("rosterCancel").addEventListener("click", () => {
  document.getElementById("rosterModalOverlay").classList.remove("open");
});

document.getElementById("rosterSubmit").addEventListener("click", async () => {
  const choices = rosterChoices();
  const btn = document.getElementById("rosterSubmit");
  btn.disabled = true;

  try {
    const r = await api("/api/active-ninjas/import/confirm", { method: "POST", body: JSON.stringify(choices) });
    const parts = [];
    if (r.addedNinjas) parts.push(`${plural(r.addedNinjas, "Ninja")} added (${plural(r.addedSessions, "class", "classes")})`);
    if (r.updatedNinjas) parts.push(`${plural(r.updatedNinjas, "Ninja")} updated`);
    if (r.addedClasses) parts.push(`${plural(r.addedClasses, "class", "classes")} added`);
    if (r.removedClasses) parts.push(`${plural(r.removedClasses, "class", "classes")} removed`);
    if (r.markedJr) parts.push(`${r.markedJr} marked JR`);
    if (r.markedAi) parts.push(`${r.markedAi} marked AI`);
    if (r.familiesUpdated) parts.push(`${plural(r.familiesUpdated, "parent")} updated`);
    if (r.removedNinjas) parts.push(`${plural(r.removedNinjas, "Ninja")} taken off the roster`);
    if (r.linkedLeads) parts.push(`${plural(r.linkedLeads, "lead")} marked enrolled`);
    if (r.renamed) parts.push(`${plural(r.renamed, "Ninja")} renamed`);
    const ups = r.beltUps || [];
    if (ups.length) parts.push(`${plural(ups.length, "Ninja")} belted up`);
    if (r.startingBelts) parts.push(`${plural(r.startingBelts, "starting belt")} recorded`);
    if (r.beltsCorrected) parts.push(`${plural(r.beltsCorrected, "belt")} corrected`);
    document.getElementById("rosterModalOverlay").classList.remove("open");
    showBannerWithDetails(rosterBanner, (parts.join(", ") || "Nothing changed") + ".", [
      { title: "Belted up (see the Belt-ups list and Rewards)", lines: ups },
      { title: "Left as they were", lines: r.skipped },
    ], parts.length ? "success" : "error");
    loadActiveNinjas();
    if (ups.length || r.startingBelts) loadBelts();
  } catch (error) {
    showBanner("rosterError", error.message, "error");
    btn.disabled = false;
  }
});

// ---- JR Ninjas: everyone in a JR class, and notes on what each one is working on ----
// Notes are shared with the whole team like everything else, newest first.

const JR_AUTHOR_KEY = "ninja.jrAuthor";
const jrKey = (name) => personKey(name).replace(/\s+/g, " ");
const jrExpanded = new Set(); // cards showing every note, not just the latest few

// The name put on new notes: whatever was typed last time on this computer, else the sign-in name.
function jrAuthor() {
  try {
    const saved = localStorage.getItem(JR_AUTHOR_KEY);
    if (saved) return saved;
  } catch (_) { /* storage blocked */ }
  return String(window.ninjaUserEmail || "").split("@")[0];
}

function rememberJrAuthor(name) {
  try { localStorage.setItem(JR_AUTHOR_KEY, name); } catch (_) { /* storage blocked */ }
}

// Saved in UTC ("2026-10-24 18:05:00"); shown as a local date.
function noteDate(createdAt) {
  const raw = String(createdAt || "");
  const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(raw) ? raw : raw.replace(" ", "T") + "Z");
  return isNaN(d) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function inlineError(node, message) {
  node.textContent = message;
  node.className = "banner show error";
}

function jrNoteItem(note, isLatest, refresh) {
  const item = el("div", { class: "jr-note" + (isLatest ? " latest" : "") });
  const text = el("div", { class: "jr-note-text", text: note.note });
  const meta = el("div", { class: "jr-note-meta" });
  meta.appendChild(el("span", {
    text: (isLatest ? "Latest · " : "") + [noteDate(note.created_at), note.author].filter(Boolean).join(" · "),
  }));
  const tools = el("span", { class: "jr-note-tools" });
  const editBtn = el("button", { class: "btn-icon btn-edit", type: "button", title: "Edit note", text: "✎" });
  const delBtn = el("button", { class: "btn-icon", type: "button", title: "Delete note", text: "✖" });
  tools.append(editBtn, delBtn);
  meta.appendChild(tools);
  item.append(text, meta);

  editBtn.addEventListener("click", () => {
    const box = el("textarea", { class: "jr-draft", rows: "3", "data-draft": "1" });
    box.value = note.note;
    const save = el("button", { class: "btn-primary", type: "button", text: "Save" });
    const cancel = el("button", { class: "btn-secondary", type: "button", text: "Cancel" });
    const error = el("div", { class: "banner" });
    const editor = el("div", { class: "jr-edit" }, [box, el("div", { class: "jr-add-row" }, [cancel, save]), error]);
    item.replaceChild(editor, text);
    tools.style.display = "none";
    box.focus();
    cancel.addEventListener("click", () => {
      item.replaceChild(text, editor);
      tools.style.display = "";
    });
    save.addEventListener("click", async () => {
      if (!box.value.trim()) { inlineError(error, "A note can't be empty. Delete it instead."); return; }
      save.disabled = true;
      try {
        await api(`/api/jr-notes/${note.id}`, { method: "PUT", body: JSON.stringify({ note: box.value }) });
        box.value = "";
        await refresh();
      } catch (e) {
        inlineError(error, e.message);
        save.disabled = false;
      }
    });
  });

  delBtn.addEventListener("click", async () => {
    const ok = await confirmDialog("Delete Note", `Delete this note?\n\n"${note.note}"`);
    if (!ok) return;
    await api(`/api/jr-notes/${note.id}`, { method: "DELETE" });
    await refresh();
  });
  return item;
}

// ---- JR skills checklist (rules in js/lib/jr_skills.js; skills listed in Settings)

const JR_STATUS_LABELS = { working: "Working on", needs_work: "Needs work", done: "Got it" };
const jrSkillsOpen = new Set(); // cards whose checklist is open

// "Needs work: ... / Working on: ... / Got it: ..." as coloured chips.
function jrSkillSummary(summary, emptyText) {
  const box = el("div", { class: "jr-skill-summary" });
  ["needs_work", "working", "done"].forEach((status) => {
    if (!summary[status].length) return;
    const line = el("div", { class: "jr-skill-line" }, [el("span", { class: "jr-skill-head", text: JR_STATUS_LABELS[status] + ":" })]);
    summary[status].forEach((s) => line.appendChild(el("span", { class: "jr-chip " + status, text: s })));
    box.appendChild(line);
  });
  if (!box.childNodes.length) box.appendChild(el("div", { class: "muted", text: emptyText || "Nothing on the skills checklist yet." }));
  return box;
}

// Every skill with a drop-down: the notes' suggestion, or what a sensei set (which always wins).
function jrChecklist(person, refresh) {
  const key = jrKey(person.name);
  const fromNotes = person.skills.filter((s) => s.source === "notes").length;
  const bySensei = person.skills.filter((s) => s.source === "sensei").length;
  const box = el("details", { class: "jr-checklist" });
  if (jrSkillsOpen.has(key)) box.setAttribute("open", "");
  box.addEventListener("toggle", () => { if (box.open) jrSkillsOpen.add(key); else jrSkillsOpen.delete(key); });
  box.appendChild(el("summary", { text: `Skills checklist`, title: `${fromNotes} suggested from notes, ${bySensei} set by a sensei` }));
  const error = el("div", { class: "banner" });
  let area = null;
  person.skills.forEach((item) => {
    if (item.area !== area) {
      area = item.area;
      box.appendChild(el("div", { class: "jr-skill-area", text: area }));
    }
    const select = el("select", { title: "Pick a status, or leave it on the notes' suggestion" });
    const auto = item.from_notes;
    select.appendChild(el("option", { value: "", text: auto ? `From notes: ${JR_STATUS_LABELS[auto.status]}` : "—" }));
    Object.entries(JR_STATUS_LABELS).forEach(([value, text]) => select.appendChild(el("option", { value, text })));
    select.value = item.source === "sensei" ? item.status : "";
    select.className = "jr-skill-select " + (item.status || "none");
    select.addEventListener("change", async () => {
      select.disabled = true;
      try {
        await api("/api/jr-skills", { method: "PUT", body: JSON.stringify({ name: person.name, uid: person.uid, skill: item.skill, status: select.value, author: jrAuthor() }) });
        await refresh();
      } catch (e) {
        inlineError(error, e.message);
        select.disabled = false;
      }
    });
    const why = item.source === "sensei"
      ? `Set by ${item.set_by || "a sensei"}${item.set_on ? " on " + noteDate(item.set_on) : ""}` +
        (auto ? ` · notes say ${JR_STATUS_LABELS[auto.status]}` : "")
      : auto ? `${noteDate(auto.date)}: "${auto.phrase}"` : "";
    box.appendChild(el("div", { class: "jr-skill-row" }, [
      el("div", {}, [el("div", { class: "jr-skill-name", text: item.skill }), why ? el("div", { class: "jr-skill-why", text: why }) : el("span")]),
      select,
    ]));
  });
  box.appendChild(error);
  box.appendChild(el("div", { class: "muted jr-skill-help", text:
    "Suggestions come from the notes (the newest note that mentions a skill). Pick a status to set it yourself; " +
    "pick the first option to go back to the notes. Change the list of skills in Settings." }));
  return box;
}

// ---- Priority: who needs a sensei's attention first ----
// "attention" = at least one skill marked Needs work; "stale" = no note yet, or none in JR_STALE_DAYS;
// "ok" = everything else. The JR view lists them in that order.

const JR_STALE_DAYS = 21;
const JR_PRIORITY = {
  attention: { rank: 0, label: "Needs work", chip: "Needs work" },
  stale: { rank: 1, label: "Needs a note", chip: "Needs a note" },
  ok: { rank: 2, label: "On track", chip: "On track" },
};
let jrFilter = "all"; // "all" | a JR_PRIORITY key
const jrAdding = new Set(); // cards with the "add note" box open

function daysSinceNote(createdAt) {
  const raw = String(createdAt || "");
  if (!raw) return null;
  const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(raw) ? raw : raw.replace(" ", "T") + "Z");
  return isNaN(d) ? null : Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

function jrPriority(person) {
  const needs = person.summary ? person.summary.needs_work.length : 0;
  const days = person.notes.length ? daysSinceNote(person.notes[0].created_at) : null;
  const level = needs ? "attention" : (days === null || days >= JR_STALE_DAYS) ? "stale" : "ok";
  let reason;
  if (level === "attention") reason = `Needs work on ${needs} skill${needs === 1 ? "" : "s"}`;
  else if (days === null) reason = "No notes yet";
  else if (level === "stale") reason = `No note for ${days} days`;
  else reason = "On track";
  return { level, needs, days, reason };
}

const jrPriorityOrder = (a, b) =>
  JR_PRIORITY[a.priority.level].rank - JR_PRIORITY[b.priority.level].rank ||
  b.priority.needs - a.priority.needs ||
  (b.priority.days === null ? Infinity : b.priority.days) - (a.priority.days === null ? Infinity : a.priority.days) ||
  a.name.localeCompare(b.name);

const lastNoteText = (days) => days === null ? "never" : days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;

// One JR Ninja. Top to bottom, most important first: why they are (or aren't) a priority,
// what to focus on next, the latest note, then the add-note box, older notes and the full checklist.
function jrCard(person, refresh, opts = {}) {
  const key = jrKey(person.name);
  const priority = person.priority || jrPriority(person);
  const card = el("div", { class: `jr-card prio-${priority.level}`, "data-person": key });

  const head = el("div", { class: "jr-card-head" });
  head.appendChild(el("div", { class: "jr-card-title" }, [
    ninjaLink(person.name, person.uid),
    el("span", { class: "jr-belt" + (person.belt ? "" : " belt-unknown"), text: person.belt ? `${person.belt} belt` : "No belt yet" }),
  ]));
  head.appendChild(el("span", { class: `jr-prio-badge ${priority.level}`, text: priority.reason }));
  card.appendChild(head);
  const sessions = el("div", { class: "sessions-cell jr-sessions" });
  sortSessions(person.sessions).forEach((r) => sessions.appendChild(sessionPill(r)));
  card.appendChild(sessions);

  // Focus: Needs work first (the priority), then Working on; Got it is just a count with the names on hover.
  if (person.summary) {
    const s = person.summary;
    const focus = el("div", { class: "jr-focus" });
    const row = (status, label, items) => {
      if (!items.length) return;
      const line = el("div", { class: `jr-focus-row ${status}` }, [el("span", { class: "jr-focus-label", text: label })]);
      const chips = el("div", { class: "jr-focus-chips" });
      items.forEach((name) => chips.appendChild(el("span", { class: "jr-chip " + status, text: name })));
      line.appendChild(chips);
      focus.appendChild(line);
    };
    row("needs_work", "Needs work", s.needs_work);
    row("working", "Working on", s.working);
    if (s.done.length) {
      focus.appendChild(el("div", { class: "jr-focus-done", title: s.done.join(", "),
        text: `✓ Got it: ${s.done.length} skill${s.done.length === 1 ? "" : "s"}` }));
    }
    if (!focus.childNodes.length) {
      focus.appendChild(el("div", { class: "muted", text: "No skills yet: add a note, or set them in the checklist below." }));
    }
    card.appendChild(focus);
  }

  // Latest note, then the rest behind a button.
  const list = el("div", { class: "jr-notes" });
  if (!person.notes.length) list.appendChild(el("div", { class: "muted jr-no-notes", text: "No notes yet." }));
  const showAll = jrExpanded.has(key);
  (showAll ? person.notes : person.notes.slice(0, 1)).forEach((n, i) => list.appendChild(jrNoteItem(n, i === 0, refresh)));
  if (person.notes.length > 1) {
    const more = el("button", {
      class: "link-btn", type: "button",
      text: showAll ? "Show only the latest note" : `Show ${person.notes.length - 1} older note${person.notes.length === 2 ? "" : "s"}`,
    });
    more.addEventListener("click", async () => {
      if (jrExpanded.has(key)) jrExpanded.delete(key); else jrExpanded.add(key);
      await refresh();
    });
    list.appendChild(more);
  }
  card.appendChild(list);

  // Add a note: one button until it's needed (always open in the JR notes window).
  const draft = el("textarea", {
    class: "jr-draft jr-new", rows: "3", "data-draft": "1",
    placeholder: "What did they work on today? What's next? (Ctrl+Enter to save)",
  });
  const author = el("input", { type: "text", class: "jr-author", placeholder: "Your name", title: "Who wrote this note" });
  author.value = jrAuthor();
  const addBtn = el("button", { class: "btn-primary", type: "button", text: "Save note" });
  const cancelBtn = el("button", { class: "btn-secondary", type: "button", text: "Cancel" });
  const error = el("div", { class: "banner" });
  const addBox = el("div", { class: "jr-add" }, [draft, el("div", { class: "jr-add-row" }, [author, cancelBtn, addBtn]), error]);
  const openBtn = el("button", { class: "btn-secondary jr-open-add", type: "button", text: "+ Add note" });
  const setOpen = (open) => {
    addBox.style.display = open ? "" : "none";
    openBtn.style.display = open ? "none" : "";
    cancelBtn.style.display = opts.alwaysOpen ? "none" : "";
    if (open) jrAdding.add(key); else jrAdding.delete(key);
  };
  setOpen(opts.alwaysOpen || jrAdding.has(key));
  openBtn.addEventListener("click", () => { setOpen(true); draft.focus(); });
  cancelBtn.addEventListener("click", () => { draft.value = ""; setOpen(false); });
  addBtn.addEventListener("click", async () => {
    const note = draft.value.trim();
    if (!note) { draft.focus(); return; }
    addBtn.disabled = true;
    try {
      await api("/api/jr-notes", { method: "POST", body: JSON.stringify({ name: person.name, note, author: author.value.trim() }) });
      rememberJrAuthor(author.value.trim());
      draft.value = "";
      if (!opts.alwaysOpen) jrAdding.delete(key);
      await refresh();
    } catch (e) {
      inlineError(error, e.message);
      addBtn.disabled = false;
    }
  });
  draft.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) addBtn.click();
  });

  const foot = el("div", { class: "jr-card-foot" });
  if (person.skills) foot.appendChild(jrChecklist(person, refresh));
  const parentBtn = el("button", { class: "btn-secondary admin-only jr-parent-btn", type: "button", text: "🔗 Parent link",
    title: "Email the parent a link and code to see this Ninja's checklist and notes" });
  parentBtn.addEventListener("click", () => openParentLink(person, refresh));
  foot.appendChild(parentBtn);
  foot.appendChild(openBtn);
  card.appendChild(addBox);
  card.appendChild(foot);
  const sent = linkSentText(person.parent_link_sent);
  card.appendChild(el("div", { class: "muted admin-only jr-link-sent", text: sent ? `Parent link last emailed ${sent}` : "Parent link: no email recorded yet" }));
  return card;
}

// Unsent "add note" text survives a redraw (and keeps its box open).
function keepJrDrafts(container, draw) {
  const drafts = {};
  container.querySelectorAll(".jr-card").forEach((card) => {
    const box = card.querySelector("textarea.jr-new");
    if (box && box.value) drafts[card.dataset.person] = box.value;
  });
  Object.keys(drafts).forEach((k) => jrAdding.add(k));
  draw();
  container.querySelectorAll(".jr-card").forEach((card) => {
    const box = card.querySelector("textarea.jr-new");
    if (box && drafts[card.dataset.person]) box.value = drafts[card.dataset.person];
  });
}

async function loadJrView() {
  const container = document.getElementById("activeJr");
  let people;
  try {
    people = await api("/api/jr-ninjas");
  } catch (error) {
    container.textContent = error.message;
    return;
  }
  people.forEach((p) => { p.priority = jrPriority(p); });
  people.sort(jrPriorityOrder);
  const search = jrKey(document.getElementById("activeSearch").value);
  const matching = !search || search === "jr" ? people : people.filter((p) =>
    jrKey(p.name).includes(search) || p.sessions.some((s) => jrKey(`${s.day} ${s.time_slot}`).includes(search)));
  const counts = { all: matching.length };
  Object.keys(JR_PRIORITY).forEach((level) => { counts[level] = matching.filter((p) => p.priority.level === level).length; });
  if (jrFilter !== "all" && !counts[jrFilter]) jrFilter = "all";
  const shown = jrFilter === "all" ? matching : matching.filter((p) => p.priority.level === jrFilter);

  keepJrDrafts(container, () => {
    container.innerHTML = "";
    if (!people.length) {
      container.appendChild(el("div", {
        class: "jr-summary muted",
        text: "No JR Ninjas yet. Importing the MyStudio schedule marks JR classes automatically, " +
          "or tick \"JR?\" on a Ninja's class with the ✎ button.",
      }));
      return;
    }

    // Filter chips double as the overview: how many need what.
    const bar = el("div", { class: "jr-toolbar" });
    const chip = (level, label) => {
      const b = el("button", {
        type: "button", class: `jr-filter ${level}` + (jrFilter === level ? " active" : ""),
        title: level === "stale" ? `No note yet, or none in the last ${JR_STALE_DAYS} days` : "",
      }, [el("span", { text: label }), el("b", { text: String(counts[level]) })]);
      b.addEventListener("click", () => { jrFilter = level; loadJrView(); });
      bar.appendChild(b);
    };
    chip("all", "All JR Ninjas");
    Object.entries(JR_PRIORITY).forEach(([level, p]) => chip(level, p.chip));
    const cardsBtn = el("button", { type: "button", class: "btn-secondary jr-cards-btn", text: "🖨 Session cards",
      title: "Print JR session cards to fill in after class (6 per page)" });
    cardsBtn.addEventListener("click", openSessionCards);
    bar.appendChild(cardsBtn);
    const allLinksBtn = el("button", { type: "button", class: "btn-secondary admin-only", text: "✉ Email all parents their links",
      title: "Email every JR family the parent page and their Ninja's code" });
    allLinksBtn.addEventListener("click", openAllParentLinks);
    bar.appendChild(allLinksBtn);
    container.appendChild(bar);
    container.appendChild(el("div", {
      class: "jr-summary muted",
      text: "Most urgent first: Needs work, then Ninjas with no recent note, then everyone on track." +
        (search && search !== "jr" ? ` ${matching.length} of ${people.length} match the search.` : "") +
        " Notes are shared with every sensei.",
    }));

    if (!shown.length) {
      container.appendChild(el("div", { class: "jr-summary muted", text: "No JR Ninjas match." }));
      return;
    }
    let level = null;
    shown.forEach((p) => {
      if (jrFilter === "all" && p.priority.level !== level) {
        level = p.priority.level;
        container.appendChild(el("h3", { class: `jr-group-head ${level}`, text: `${JR_PRIORITY[level].label} (${counts[level]})` }));
      }
      container.appendChild(jrCard(p, loadJrView));
    });
  });
}

document.getElementById("viewJrBtn").addEventListener("click", () => setActiveView("jr"));

// The 📝 button on a JR Ninja in the schedule.
async function openJrNotes(name) {
  const body = document.getElementById("jrModalBody");
  const draw = async () => {
    const people = await api("/api/jr-ninjas");
    const person = people.find((p) => jrKey(p.name) === jrKey(name)) || { name, belt: "", sessions: [], notes: [] };
    keepJrDrafts(body, () => {
      body.innerHTML = "";
      body.appendChild(jrCard(person, draw, { alwaysOpen: true }));
    });
  };
  await draw();
  document.getElementById("jrModalOverlay").classList.add("open");
  const box = body.querySelector("textarea.jr-new");
  if (box) box.focus();
}

document.getElementById("jrModalClose").addEventListener("click", () => {
  document.getElementById("jrModalOverlay").classList.remove("open");
  if (activeView === "jr") loadJrView();
});

// ---- JR session cards: printed cards to fill in after class (js/pdf/session_cards.js) ----

const CARDS_SKILLS_KEY = "ninja.cardSkills"; // the skills picked last time on this computer
let cardsOptions = null; // GET /api/jr-session-cards/options

function savedCardSkills() {
  try { return JSON.parse(localStorage.getItem(CARDS_SKILLS_KEY)) || []; } catch (_) { return []; }
}

function pickedCardSkills() {
  return [...document.querySelectorAll("#cardsSkills input:checked")].map((b) => b.value);
}

function renderCardSkills(picked) {
  const box = document.getElementById("cardsSkills");
  box.innerHTML = "";
  const max = cardsOptions.max_skills;
  const count = () => {
    document.getElementById("cardsSkillCount").textContent = `(${pickedCardSkills().length} of ${max} picked)`;
  };
  let area = null;
  cardsOptions.skills.forEach((s) => {
    if (s.area !== area) {
      area = s.area;
      box.appendChild(el("div", { class: "cards-area", text: area }));
    }
    const tick = el("input", { type: "checkbox", value: s.label });
    tick.checked = picked.includes(s.label);
    tick.addEventListener("change", () => {
      if (tick.checked && pickedCardSkills().length > max) {
        tick.checked = false;
        showBanner("cardsBanner", `A card has room for ${max} skills. Untick one first.`, "error");
      } else hideBanner("cardsBanner");
      count();
    });
    box.appendChild(el("label", {}, [tick, document.createTextNode(s.label)]));
  });
  count();
}

function applyCardsFor() {
  document.getElementById("cardsPagesField").style.display = document.getElementById("cardsFor").value ? "none" : "";
}

async function openSessionCards() {
  hideBanner("activeImportBanner");
  try {
    cardsOptions = await api("/api/jr-session-cards/options");
  } catch (error) {
    showBanner("activeImportBanner", error.message, "error");
    return;
  }
  hideBanner("cardsBanner");
  const pick = document.getElementById("cardsFor");
  pick.innerHTML = "";
  pick.appendChild(el("option", { value: "", text: "None - blank cards to write names on" }));
  cardsOptions.days.forEach((d) => pick.appendChild(el("option", { value: d.day, text: `JR Ninjas on ${d.day} (${plural(d.ninjas, "card")})` })));
  const today = new Date().toLocaleDateString("en-US", { weekday: "long" });
  pick.value = cardsOptions.days.some((d) => d.day === today) ? today : "";
  document.getElementById("cardsPages").max = String(cardsOptions.max_pages);
  const labels = cardsOptions.skills.map((s) => s.label);
  const saved = savedCardSkills().filter((s) => labels.includes(s));
  renderCardSkills(saved.length ? saved : cardsOptions.picked);
  applyCardsFor();
  document.getElementById("cardsModalOverlay").classList.add("open");
}

document.getElementById("printSessionCardsBtn").addEventListener("click", () => {
  document.querySelectorAll("details.menu[open]").forEach((d) => d.removeAttribute("open"));
  openSessionCards();
});
document.getElementById("cardsFor").addEventListener("change", applyCardsFor);
document.getElementById("cardsSkillsReset").addEventListener("click", () => {
  try { localStorage.removeItem(CARDS_SKILLS_KEY); } catch (_) { /* storage blocked */ }
  hideBanner("cardsBanner");
  renderCardSkills(cardsOptions.picked);
});
document.getElementById("cardsCancel").addEventListener("click", () => {
  document.getElementById("cardsModalOverlay").classList.remove("open");
});
document.getElementById("cardsMake").addEventListener("click", async () => {
  const button = document.getElementById("cardsMake");
  const skills = pickedCardSkills();
  try { localStorage.setItem(CARDS_SKILLS_KEY, JSON.stringify(skills)); } catch (_) { /* storage blocked */ }
  const day = document.getElementById("cardsFor").value;
  const portal = window.ninjaParentAccess ? window.ninjaParentAccess.parentPageUrl(location.href).replace(/^https?:\/\//, "") : "";
  button.disabled = true;
  try {
    const result = await api("/api/jr-session-cards", { method: "POST", body: JSON.stringify({
      day, pages: Number(document.getElementById("cardsPages").value) || 1, skills, portal,
    }) });
    openDownload(result);
    showBanner("cardsBanner", day
      ? `Downloaded: ${plural(result.named, "card")} for ${day}` + (result.count > result.named ? ` and ${plural(result.count - result.named, "blank card")} to fill the last page.` : ".")
      : `Downloaded ${plural(result.pages, "page")} of blank cards (${result.count} cards).`, "success");
  } catch (error) {
    showBanner("cardsBanner", error.message, "error");
  } finally {
    button.disabled = false;
  }
});

// ---- Parent link: a JR Ninja's parent code, and the email that sends it (admins only) ----
// The code is made and checked by the shared database (parent_code / parent_view in
// supabase/schema.sql); with it, parent.html shows only this Ninja's checklist and notes.

let parentLink = null; // { uid, name, family, code, sent, refresh }

/** "2026-12-28T15:00:00Z" -> "Dec 28, 2026 (today)"; "" when no email is recorded. */
function linkSentText(iso) {
  const at = new Date(iso || "");
  if (isNaN(at)) return "";
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.max(0, Math.round((midnight(new Date()) - midnight(at)) / 86400000));
  return at.toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) +
    ` (${days === 0 ? "today" : days === 1 ? "yesterday" : days + " days ago"})`;
}

// Remembers for the whole team that these Ninjas' parent link email was opened. Returns the time, or "".
async function recordLinkSent(uids, bannerId) {
  try {
    return (await api("/api/jr-ninjas/parent-link-sent", { method: "POST", body: JSON.stringify({ uids }) })).at;
  } catch (error) {
    showBanner(bannerId, "The email opened, but its date could not be saved: " + error.message, "error");
    return "";
  }
}

// Records by hand an email the app didn't open. day: "YYYY-MM-DD", or "" to clear the record.
// Returns the saved time ("" when cleared), or null when it could not be saved.
async function recordLinkSentOn(uids, day, bannerId) {
  try {
    return (await api("/api/jr-ninjas/parent-link-sent", { method: "POST", body: JSON.stringify({ uids, date: day }) })).at;
  } catch (error) {
    showBanner(bannerId, error.message, "error");
    return null;
  }
}

/** Sets a date box to today, and stops it going past today. */
function resetSentDate(id) {
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
  const input = document.getElementById(id);
  input.max = today;
  input.value = today;
}

function parentLinkError(error) {
  const missing = error && (error.status === 404 || error.code === "PGRST202" || /could not find the function/i.test(error.message || ""));
  return missing
    ? "The shared database doesn't have parent codes yet. Run supabase/schema.sql in Supabase (SQL Editor) once, then try again."
    : (error && error.message) || "Something went wrong.";
}

function renderParentLink() {
  const access = window.ninjaParentAccess;
  const mail = window.ninjaParentEmail;
  const { name, family, code } = parentLink;
  const sent = linkSentText(parentLink.sent);
  document.getElementById("parentLinkSent").textContent = sent ? `Last emailed: ${sent}` : "Last emailed: no email recorded yet";
  const page = access.parentPageUrl(location.href);
  document.getElementById("parentLinkCode").textContent = code || "…";
  document.getElementById("parentLinkPage").textContent = "Parent page: " + page;
  const emails = mail.splitEmails(family && family.email);
  document.getElementById("parentLinkTo").textContent = emails.length
    ? `The email goes to ${family.name ? family.name + " " : ""}(${emails.join(", ")}), with ${mail.RECORD_BCC} in Bcc for our records. You check it and press Send in Outlook.`
    : "There is no parent email on file for this Ninja, so the email opens without an address: type it in, or add it with Edit on the Ninja's page first.";
  const message = access.parentLinkEmail({ ninja: name, parent: family && family.name, link: page, code });
  const choice = savedEmailChoice();
  const link = document.getElementById("parentLinkEmail");
  link.href = code ? mail.composeLink(choice, { to: emails, bcc: [mail.RECORD_BCC], subject: message.subject, body: message.body }) : "#";
  if (choice === "mailto") link.removeAttribute("target"); else link.target = "_blank";
  link.classList.toggle("disabled", !code);
  document.getElementById("parentLinkCopy").disabled = !code;
  parentLink.message = message;
}

async function loadParentCode(makeNew) {
  hideBanner("parentLinkBanner");
  parentLink.code = "";
  renderParentLink();
  try {
    parentLink.code = await window.ninjaParentAccess.code(parentLink.uid, makeNew);
    renderParentLink();
    if (makeNew) showBanner("parentLinkBanner", "New code made. The old code no longer works - email the new one to the parent.", "success");
  } catch (error) {
    showBanner("parentLinkBanner", parentLinkError(error), "error");
  }
}

async function openParentLink(person, refresh) {
  if (!isAdminNow() || !window.ninjaParentAccess) return;
  let ninja;
  try {
    const uid = person.uid || (await api("/api/ninjas/find?name=" + encodeURIComponent(person.name))).uid;
    ninja = await api("/api/ninjas/" + encodeURIComponent(uid));
  } catch (error) {
    await confirmDialog("No Ninja record", error.message);
    return;
  }
  parentLink = { uid: ninja.uid, name: ninja.name, family: ninja.family || null, code: "", sent: ninja.parent_link_sent || "", refresh };
  document.getElementById("parentLinkTitle").textContent = `Parent link for ${ninja.name}`;
  document.querySelectorAll("#parentLinkOverlay details.menu[open]").forEach((d) => d.removeAttribute("open"));
  resetSentDate("parentLinkSentDate");
  document.getElementById("parentLinkOverlay").classList.add("open");
  await loadParentCode(false);
}

document.getElementById("parentLinkEmail").addEventListener("click", async () => {
  if (!parentLink || !parentLink.code) return;
  if (document.getElementById("parentLinkEmail").target === "_blank") copyRecordBcc("parentLinkBanner");
  const opened = parentLink;
  const at = await recordLinkSent([opened.uid], "parentLinkBanner");
  if (!at) return;
  opened.sent = at;
  if (parentLink === opened) document.getElementById("parentLinkSent").textContent = `Last emailed: ${linkSentText(at)}`;
  if (opened.refresh) opened.refresh();
});
async function saveParentLinkSent(day, message) {
  const shown = parentLink;
  const at = await recordLinkSentOn([shown.uid], day, "parentLinkBanner");
  if (at === null) return;
  shown.sent = at;
  if (parentLink === shown) {
    renderParentLink();
    showBanner("parentLinkBanner", message, "success");
  }
  if (shown.refresh) shown.refresh();
}
document.getElementById("parentLinkRecord").addEventListener("click", () => {
  const day = document.getElementById("parentLinkSentDate").value;
  if (!day) { showBanner("parentLinkBanner", "Pick the date the email was sent.", "error"); return; }
  saveParentLinkSent(day, "Recorded as sent. No email was opened.");
});
document.getElementById("parentLinkClear").addEventListener("click", () => {
  document.querySelectorAll("#parentLinkOverlay details.menu[open]").forEach((d) => d.removeAttribute("open"));
  saveParentLinkSent("", "Last emailed date cleared.");
});
document.getElementById("parentLinkCopy").addEventListener("click", async () => {
  if (!parentLink || !parentLink.code) return;
  const { subject, body } = parentLink.message;
  try {
    await navigator.clipboard.writeText(`${subject}\n\n${body}`);
    showBanner("parentLinkBanner", "Message copied (subject first) - paste it into an email or the CRM.", "success");
  } catch (_) {
    showBanner("parentLinkBanner", "This browser would not copy. Use the Email button instead.", "error");
  }
});
document.getElementById("parentLinkNew").addEventListener("click", async () => {
  document.querySelectorAll("#parentLinkOverlay details.menu[open]").forEach((d) => d.removeAttribute("open"));
  const ok = await confirmDialog("Make a new code",
    `Make a new parent code for ${parentLink.name}?\n\nThe old code stops working straight away, so the parent will need the new one.`);
  if (ok) await loadParentCode(true);
});
document.getElementById("parentLinkOff").addEventListener("click", async () => {
  document.querySelectorAll("#parentLinkOverlay details.menu[open]").forEach((d) => d.removeAttribute("open"));
  const ok = await confirmDialog("Turn off parent access",
    `Turn off parent access for ${parentLink.name}?\n\nTheir code stops working straight away. You can make a new code later.`);
  if (!ok) return;
  try {
    await window.ninjaParentAccess.turnOff(parentLink.uid);
    document.getElementById("parentLinkOverlay").classList.remove("open");
  } catch (error) {
    showBanner("parentLinkBanner", parentLinkError(error), "error");
  }
});
document.getElementById("parentLinkClose").addEventListener("click", () => {
  document.getElementById("parentLinkOverlay").classList.remove("open");
});

// ---- Email all parents their links: every JR family, one email each (admins only) ----

let allLinks = null; // { run, families: [{key, parent, emails, kids: [{uid, name, code, sent}]}], opened: Set }

// "Last emailed Dec 28, 2026 (today)", or per child when brothers and sisters differ.
function familySentText(f) {
  const each = f.kids.map((k) => linkSentText(k.sent) || "no email recorded yet");
  return "Last emailed: " + (new Set(each).size === 1 ? each[0] : f.kids.map((k, i) => `${k.name}: ${each[i]}`).join(" · "));
}

function allLinksMessage(f) {
  const access = window.ninjaParentAccess;
  return access.parentLinkEmail({ parent: f.parent, link: access.parentPageUrl(location.href),
    kids: f.kids.map((k) => ({ ninja: k.name, code: k.code })) });
}

function allLinksChoice() {
  return savedEmailChoice();
}

function renderAllLinks() {
  const mail = window.ninjaParentEmail;
  const list = document.getElementById("allLinksList");
  list.innerHTML = "";
  const withEmail = allLinks.families.filter((f) => f.emails.length);
  const noEmail = allLinks.families.filter((f) => !f.emails.length);
  const left = withEmail.filter((f) => !allLinks.opened.has(f.key)).length;
  const kids = allLinks.families.reduce((n, f) => n + f.kids.length, 0);
  document.getElementById("allLinksSummary").textContent =
    `${plural(kids, "JR Ninja")} in ${plural(allLinks.families.length, "family", "families")}: ` +
    `${plural(withEmail.length, "email")} to send (each with ${window.ninjaParentEmail.RECORD_BCC} in Bcc for our records)` + (noEmail.length ? `, ${plural(noEmail.length, "family", "families")} with no parent email (copy their message instead)` : "") + ".";
  const next = document.getElementById("allLinksNext");
  next.textContent = left ? `Open next email (${left} left)` : withEmail.length ? "All emails opened" : "No emails to open";
  next.disabled = !left;

  const choice = allLinksChoice();
  [...withEmail, ...noEmail].forEach((f) => {
    const message = allLinksMessage(f);
    const who = el("div", { class: "all-links-who" }, [
      el("b", { text: f.kids.map((k) => k.name).join(", ") }),
      el("div", { class: "muted", text: f.emails.length ? `${f.parent ? f.parent + " · " : ""}${f.emails.join(", ")}` : `${f.parent ? f.parent + " · " : ""}no parent email on file` }),
      el("div", { class: "muted", text: familySentText(f) }),
    ]);
    const actions = el("div", { class: "all-links-actions" });
    if (f.emails.length) {
      const opened = allLinks.opened.has(f.key);
      const a = el("a", { class: "btn-primary btn-small all-links-open" + (opened ? " opened" : ""), "data-key": f.key,
        href: mail.composeLink(choice, { to: f.emails, bcc: [mail.RECORD_BCC], subject: message.subject, body: message.body }), text: opened ? "✓ Done" : "Email" });
      if (choice !== "mailto") { a.target = "_blank"; a.rel = "noopener"; }
      // Redrawn after the click has opened the email.
      a.addEventListener("click", () => {
        allLinks.opened.add(f.key);
        if (choice !== "mailto") copyRecordBcc("allLinksBanner");
        setTimeout(renderAllLinks, 0);
        recordLinkSent(f.kids.map((k) => k.uid), "allLinksBanner").then((at) => {
          if (!at) return;
          f.kids.forEach((k) => { k.sent = at; });
          renderAllLinks();
        });
      });
      actions.appendChild(a);
    }
    const copy = el("button", { class: "btn-secondary btn-small", type: "button", text: "Copy message" });
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(`${message.subject}\n\n${message.body}`);
        showBanner("allLinksBanner", `Message for ${f.kids.map((k) => k.name).join(", ")} copied.`, "success");
      } catch (_) {
        showBanner("allLinksBanner", "This browser would not copy.", "error");
      }
    });
    actions.appendChild(copy);
    const already = el("button", { class: "btn-secondary btn-small", type: "button", text: "Already sent",
      title: "Record that this family's email was sent on the date picked above, without opening an email" });
    already.addEventListener("click", async () => {
      const day = document.getElementById("allLinksSentDate").value;
      if (!day) { showBanner("allLinksBanner", "Pick the date the emails were sent first.", "error"); return; }
      const at = await recordLinkSentOn(f.kids.map((k) => k.uid), day, "allLinksBanner");
      if (at === null) return;
      f.kids.forEach((k) => { k.sent = at; });
      allLinks.opened.add(f.key); // "Open next email" skips them
      renderAllLinks();
      showBanner("allLinksBanner", `Recorded as sent for ${f.kids.map((k) => k.name).join(", ")}.`, "success");
    });
    actions.appendChild(already);
    list.appendChild(el("div", { class: "all-links-row" + (allLinks.opened.has(f.key) ? " done" : "") }, [who, actions]));
  });
}

async function openAllParentLinks() {
  if (!isAdminNow() || !window.ninjaParentAccess) return;
  const run = {};
  allLinks = { run, families: [], opened: allLinks ? allLinks.opened : new Set() };
  hideBanner("allLinksBanner");
  document.getElementById("allLinksList").innerHTML = "";
  document.getElementById("allLinksNext").disabled = true;
  resetSentDate("allLinksSentDate");
  const summary = document.getElementById("allLinksSummary");
  summary.textContent = "Finding JR Ninjas and their parents…";
  document.getElementById("allLinksOverlay").classList.add("open");

  try {
    const families = new Map();
    for (const p of await api("/api/jr-ninjas")) {
      const uid = p.uid || (await api("/api/ninjas/find?name=" + encodeURIComponent(p.name)).catch(() => ({}))).uid;
      if (!uid) continue;
      const ninja = await api("/api/ninjas/" + encodeURIComponent(uid));
      const family = ninja.family || null;
      const emails = window.ninjaParentEmail.splitEmails(family && family.email);
      const key = (family && family.uid) || emails.join(",") || "n:" + uid;
      if (!families.has(key)) families.set(key, { key, parent: (family && family.name) || "", emails, kids: [] });
      families.get(key).kids.push({ uid: ninja.uid, name: ninja.name, code: "", sent: ninja.parent_link_sent || "" });
    }
    const all = [...families.values()].sort((a, b) => a.kids[0].name.localeCompare(b.kids[0].name));
    const kids = all.flatMap((f) => f.kids);
    if (!kids.length) { summary.textContent = "There are no JR Ninjas yet."; return; }
    // One at a time: a code is made for anyone who has none (and recorded in the activity log).
    for (let i = 0; i < kids.length; i++) {
      if (allLinks.run !== run) return; // closed, or opened again
      summary.textContent = `Getting parent codes: ${i + 1} of ${kids.length}…`;
      kids[i].code = await window.ninjaParentAccess.code(kids[i].uid, false);
    }
    if (allLinks.run !== run) return;
    allLinks.families = all;
    renderAllLinks();
  } catch (error) {
    if (allLinks.run !== run) return;
    summary.textContent = "";
    showBanner("allLinksBanner", parentLinkError(error), "error");
  }
}

document.getElementById("allLinksNext").addEventListener("click", () => {
  const link = document.querySelector("#allLinksList .all-links-open:not(.opened)");
  if (link) link.click();
});
document.getElementById("allLinksClose").addEventListener("click", () => {
  if (allLinks) allLinks.run = null;
  document.getElementById("allLinksOverlay").classList.remove("open");
  if (activeView === "jr") loadJrView(); // the cards show the new dates
});

// ---- Add / Edit modal: one Ninja, any number of sessions ----

let sessionRows = [];   // [{id?, day, time_slot, is_ai}] being edited
let editingOriginalName = null;
let editingUid = null;  // the Ninja record being edited (null when adding)

function fillFamilyFields(row) {
  document.getElementById("af_parent_name").value = (row && row.family_name) || "";
  document.getElementById("af_parent_email").value = (row && row.family_email) || "";
  document.getElementById("af_parent_phone").value = (row && row.family_phone) || "";
  document.getElementById("af_family_note").textContent = "";
}

// "Also the parent of Emma Park · came from lead #12" under the parent fields.
async function showFamilyNote(uid) {
  const note = document.getElementById("af_family_note");
  if (!uid) return;
  try {
    const ninja = await api("/api/ninjas/" + encodeURIComponent(uid));
    if (editingUid !== uid) return; // a different Ninja was opened meanwhile
    const parts = [];
    if (ninja.siblings && ninja.siblings.length) {
      parts.push("Also the parent of " + ninja.siblings.map((x) => x.name).join(", ") + " (changes apply to them too)");
    }
    (ninja.leads || []).forEach((l) => parts.push(`came from lead #${l.entry_number}`));
    note.textContent = parts.join(" · ");
  } catch (error) {
    note.textContent = ""; // older data or a Ninja removed meanwhile: the fields still work
  }
}

function dayIndex(day) {
  if (isDropIn(day)) return 98; // after the weekdays, before anything unknown
  const i = (settings.schedule_days || []).indexOf(day);
  return i === -1 ? 99 : i;
}

function renderSessionRows() {
  const container = document.getElementById("af_sessions");
  container.innerHTML = "";

  sessionRows.forEach((sess, index) => {
    const line = el("div", { class: "session-row" });

    const daySelect = el("select");
    populateActiveDayDropdown(daySelect, sess.day);

    const timeInput = el("input", { type: "text", placeholder: "4 PM - 5 PM", list: "timeSlotOptions" });
    // A drop-in can come at any time, so the time is optional there.
    const timeHint = () => { timeInput.placeholder = isDropIn(sess.day) ? "Any time (optional)" : "4 PM - 5 PM"; };
    timeHint();
    daySelect.addEventListener("change", () => { sess.day = daySelect.value; timeHint(); });
    timeInput.value = sess.time_slot || "";
    timeInput.addEventListener("input", () => { sess.time_slot = timeInput.value; });

    const aiBox = el("input", { type: "checkbox", title: "Artificial Intelligence class" });
    aiBox.checked = !!sess.is_ai;
    aiBox.addEventListener("change", () => { sess.is_ai = aiBox.checked; });
    const aiCell = el("label", { class: "session-ai" }, [aiBox]);

    const jrBox = el("input", { type: "checkbox", title: "JR (ScratchJr) class" });
    jrBox.checked = !!sess.is_jr;
    jrBox.addEventListener("change", () => { sess.is_jr = jrBox.checked; });
    const jrCell = el("label", { class: "session-ai" }, [jrBox]);

    const removeBtn = el("button", { class: "btn-icon", type: "button", title: "Remove this session", text: "\u2716" });
    removeBtn.addEventListener("click", () => {
      sessionRows.splice(index, 1);
      if (sessionRows.length === 0) sessionRows.push({ day: "", time_slot: "", is_ai: false, is_jr: false });
      renderSessionRows();
    });

    [daySelect, timeInput, aiCell, jrCell, removeBtn].forEach((node) => line.appendChild(node));
    container.appendChild(line);
  });
}

function refreshTimeSlotSuggestions() {
  const list = document.getElementById("timeSlotOptions");
  list.innerHTML = "";
  const slots = [...new Set(activeRowsCache.map((r) => (r.time_slot || "").trim()).filter(Boolean))]
    .sort((a, b) => timeSlotSortKey(a) - timeSlotSortKey(b) || a.localeCompare(b));
  slots.forEach((slot) => list.appendChild(el("option", { value: slot })));
}

// Belt dropdown: the Settings belt colours, plus the Ninja's current belt if it isn't one of them.
let editingBelt = ""; // the belt the Ninja had when the edit window opened

// Belt position in the Settings order (-1 = blank or not a Settings belt).
function beltRank(belt) {
  const order = (settings.belt_options || []).map((b) => String(b).trim().toLowerCase().replace(/\s+belts?$/, ""));
  return order.indexOf(String(belt || "").trim().toLowerCase().replace(/\s+belts?$/, ""));
}

// Raising a belt that was already set: offer to record it as a belt-up (ticked).
function updateBeltUpOption() {
  const chosen = document.getElementById("af_belt").value;
  const higher = !!editingBelt && beltRank(chosen) > beltRank(editingBelt) && beltRank(editingBelt) >= 0;
  document.getElementById("af_belt_up_row").style.display = higher ? "flex" : "none";
  if (higher) {
    document.getElementById("af_belt_up_text").textContent =
      `Record ${editingBelt} \u2192 ${chosen} as a belt-up on the Belt-ups list (Rewards will count it). Untick to only fix a mistake.`;
  }
}
document.getElementById("af_belt").addEventListener("change", updateBeltUpOption);

function fillBeltSelect(current) {
  editingBelt = current || "";
  document.getElementById("af_belt_up").checked = true;
  const select = document.getElementById("af_belt");
  select.innerHTML = "";
  const belts = (settings.belt_options || []).map((b) => formatBeltName(String(b).trim())).filter(Boolean);
  if (current && !belts.some((b) => b.toLowerCase() === current.toLowerCase())) belts.push(current);
  select.appendChild(el("option", { value: "", text: "Not set (use the Belt-ups list)" }));
  belts.forEach((b) => select.appendChild(el("option", { value: b, text: b })));
  select.value = belts.find((b) => b.toLowerCase() === current.toLowerCase()) || "";
  updateBeltUpOption();
}

async function openActiveModal(row) {
  if (!isAdminNow()) return; // regular accounts only look at the schedule
  hideBanner("activeFormError");
  refreshTimeSlotSuggestions();

  if (row) {
    editingOriginalName = row.name;
    editingUid = row.ninja_uid || null;
    document.getElementById("activeModalTitle").textContent = "Edit Ninja";
    document.getElementById("af_name").value = row.name;

    // Load every session this Ninja has (not just the row that was clicked).
    let all = [];
    try {
      all = editingUid
        ? await api("/api/active-ninjas/person?uid=" + encodeURIComponent(editingUid))
        : await api("/api/active-ninjas/person?name=" + encodeURIComponent(row.name));
    } catch (error) {
      all = [row];
    }
    if (all.length === 0) all = [row];
    fillBeltSelect((all.find((r) => r.belt) || {}).belt || "");
    fillFamilyFields(all[0]);
    showFamilyNote(editingUid);

    sessionRows = all
      .map((r) => ({ id: r.id, day: r.day || "", time_slot: r.time_slot || "", is_ai: !!r.is_ai, is_jr: !!r.is_jr }))
      .sort((a, b) => dayIndex(a.day) - dayIndex(b.day) ||
                      timeSlotSortKey(a.time_slot) - timeSlotSortKey(b.time_slot));
  } else {
    editingOriginalName = null;
    editingUid = null;
    document.getElementById("activeModalTitle").textContent = "Add Ninja";
    document.getElementById("af_name").value = "";
    fillBeltSelect("");
    fillFamilyFields(null);
    sessionRows = [{ day: "", time_slot: "", is_ai: false, is_jr: false }];
  }

  renderSessionRows();
  document.getElementById("activeModalOverlay").classList.add("open");
}

document.getElementById("addActiveBtn").addEventListener("click", () => openActiveModal(null));

document.getElementById("addSessionBtn").addEventListener("click", () => {
  // Start the new row from the previous one: same day is the common case
  // (regular hour then AI hour), and it saves retyping.
  const last = sessionRows[sessionRows.length - 1] || { day: "", time_slot: "" };
  sessionRows.push({ day: last.day, time_slot: "", is_ai: false, is_jr: !!last.is_jr });
  renderSessionRows();
  const inputs = document.querySelectorAll("#af_sessions .session-row input[type=text]");
  if (inputs.length) inputs[inputs.length - 1].focus();
});

document.getElementById("activeModalCancel").addEventListener("click", () => {
  document.getElementById("activeModalOverlay").classList.remove("open");
});

document.getElementById("activeModalSubmit").addEventListener("click", async () => {
  const payload = {
    uid: editingUid,
    original_name: editingOriginalName,
    name: document.getElementById("af_name").value,
    belt: document.getElementById("af_belt").value,
    belt_up: document.getElementById("af_belt_up_row").style.display === "none" || document.getElementById("af_belt_up").checked,
    family: {
      name: document.getElementById("af_parent_name").value,
      email: document.getElementById("af_parent_email").value,
      phone: document.getElementById("af_parent_phone").value,
    },
    sessions: sessionRows
      .filter((s) => s.id || s.day || (s.time_slot || "").trim() || s.is_ai || s.is_jr)
      .map((s) => ({ id: s.id, day: s.day, time_slot: s.time_slot, is_ai: s.is_ai, is_jr: s.is_jr })),
  };

  const btn = document.getElementById("activeModalSubmit");
  btn.disabled = true;

  try {
    await api("/api/active-ninjas/person", { method: "POST", body: JSON.stringify(payload) });
    document.getElementById("activeModalOverlay").classList.remove("open");
    loadActiveNinjas();
  } catch (error) {
    showBanner("activeFormError", error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

// ---- Bulk Add modal ----

document.getElementById("bulkAddActiveBtn").addEventListener("click", () => {
  document.getElementById("bulkActiveText").value = "";
  hideBanner("bulkActiveBanner");
  document.getElementById("bulkActiveModalOverlay").classList.add("open");
});

document.getElementById("bulkActiveCancel").addEventListener("click", () => {
  document.getElementById("bulkActiveModalOverlay").classList.remove("open");
});

document.getElementById("bulkActiveSubmit").addEventListener("click", async () => {
  const text = document.getElementById("bulkActiveText").value;
  const btn = document.getElementById("bulkActiveSubmit");
  btn.disabled = true;

  try {
    const result = await api("/api/active-ninjas/bulk", { method: "POST", body: JSON.stringify({ text }) });
    showImportResult("bulkActiveBanner", result, "added");
    if (result.successCount > 0) {
      document.getElementById("bulkActiveText").value = "";
      loadActiveNinjas();
    }
  } catch (error) {
    showBanner("bulkActiveBanner", error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

// ================================================================
// LEADS
// ================================================================

// Same normalizing as js/api/leads.js, so "(905) 555-1234" matches "905-555-1234".
function leadPhoneKey(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return digits.length >= 7 ? digits : "";
}

function leadEmailKey(value) {
  const email = String(value || "").trim().toLowerCase();
  return email.includes("@") ? email : "";
}

const LEAD_GROUP_TITLES = {
  upcoming: "Upcoming GBS - soonest first",
  past: "Past GBS - most recent first",
  none: "No GBS date",
};

// ---- Upcoming GBS as cards: one per lead, grouped by day, soonest first ----
// The most useful things first: when (day + time), who (child, age, GBS type), how to reach the
// parent (tap to call / email), then what staff should know (coding experience, comments).

// "2026-11-21" -> {when: "Tomorrow", date: "Saturday, Nov 21", days: 1}
function gbsDayLabel(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  const today = new Date();
  const days = Math.round((day - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
  const when = days <= 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`;
  return { when, days, date: day.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" }) };
}

function leadContact(icon, value, href, dup, dupWhat) {
  const line = el("div", { class: "gbs-contact" + (dup ? " dup" : "") }, [el("span", { class: "gbs-contact-icon", text: icon })]);
  line.appendChild(el("a", { href, text: value }));
  if (dup) line.appendChild(el("span", { class: "dup-badge", title: `Another lead has this same ${dupWhat}`, text: "Duplicate" }));
  return line;
}

const NO_CHILD_NAME = "(child's name not found)"; // what supabase/schema.sql add_lead_inquiry() saves

function upcomingLeadCard(row, flags) {
  const card = el("div", { class: "gbs-card" });

  // When
  const head = el("div", { class: "gbs-card-head" });
  head.appendChild(el("div", { class: "gbs-time" + (row.gbs_time ? "" : " missing"), text: row.gbs_time || "Time not set" }));
  const tools = el("div", { class: "gbs-card-tools" });
  const box = el("input", { type: "checkbox", title: isAdminNow() ? "Select (for totem tags or delete)" : "Select (for totem tags)" });
  box.checked = leadsSelected.has(row.id);
  box.addEventListener("change", () => {
    if (box.checked) leadsSelected.add(row.id); else leadsSelected.delete(row.id);
    updateLeadsSelectionUI();
  });
  const editBtn = el("button", { class: "btn-icon btn-edit admin-only", type: "button", title: "Edit this lead", text: "\u270e" });
  editBtn.addEventListener("click", () => openLeadModal(row));
  tools.append(box, editBtn);
  head.appendChild(tools);
  card.appendChild(head);

  // Who
  const childName = row.ninja_name && row.ninja_name !== NO_CHILD_NAME ? row.ninja_name : "";
  const who = el("div", { class: "gbs-who" }, [el("span", { class: "gbs-name" + (childName ? "" : " missing"), text: childName || "Child's name not found" })]);
  if (row.age) who.appendChild(el("span", { class: "gbs-age", text: `Age ${row.age}` }));
  if (row.gbs_type) who.appendChild(el("span", { class: "gbs-type", text: row.gbs_type }));
  if (row.enrolled) {
    const badge = el("button", { class: "enrolled-badge", type: "button", title: "This child is now a Ninja - open their page", text: "Enrolled" });
    badge.addEventListener("click", () => openNinjaProfile({ uid: row.ninja_uid }));
    who.appendChild(badge);
  }
  card.appendChild(who);

  // Parent + how to reach them
  const contact = el("div", { class: "gbs-parent" });
  contact.appendChild(el("div", { class: "gbs-parent-name", text: row.parent_name ? `Parent: ${row.parent_name}` : "Parent: not given" }));
  if (row.phone_number) {
    contact.appendChild(leadContact("\u260e", row.phone_number, "tel:" + String(row.phone_number).replace(/[^\d+]/g, ""), flags.isDupPhone(row), "phone number"));
  }
  if (row.email) contact.appendChild(leadContact("\u2709", row.email, "mailto:" + row.email, flags.isDupEmail(row), "email"));
  card.appendChild(contact);

  // What staff should know
  const facts = [["Coding experience", row.coding_experience], ["Comments", row.comments]].filter(([, v]) => String(v || "").trim());
  if (facts.length) {
    const dl = el("div", { class: "gbs-facts" });
    facts.forEach(([label, value]) => dl.append(el("div", { class: "gbs-fact-label", text: label }), el("div", { class: "gbs-fact", text: value })));
    card.appendChild(dl);
  }

  // Things to sort out before they arrive
  const warnings = [];
  if (!row.gbs_time) warnings.push("No GBS time");
  if (!row.phone_number && !row.email) warnings.push(isAdminNow() ? "No phone or email" : "No phone number");
  if (!row.staff_name) warnings.push("No staff assigned");
  if (warnings.length) card.appendChild(el("div", { class: "gbs-warnings" }, warnings.map((w) => el("span", { text: "⚠ " + w }))));

  const foot = el("div", { class: "gbs-card-foot" });
  if (row.staff_name) foot.appendChild(el("span", { class: "gbs-chip", text: `Staff: ${row.staff_name}` }));
  if (row.post_gbs_follow_up) foot.appendChild(el("span", { class: "gbs-chip", text: `Follow-up: ${row.post_gbs_follow_up}` }));
  if (row.gbs_completed) foot.appendChild(el("span", { class: "gbs-chip", text: `Completed: ${row.gbs_completed}` }));
  foot.appendChild(el("span", { class: "gbs-entry", text: `Lead #${row.entry_number}` + (row.lead_date ? ` · added ${row.lead_date}` : "") }));
  card.appendChild(foot);
  return card;
}

function renderUpcomingLeads(rows, flags, emptyText) {
  const box = document.getElementById("upcomingLeads");
  if (!box) return; // an old saved copy of the page without this list
  box.innerHTML = "";
  if (!rows.length) {
    box.appendChild(el("div", { class: "empty-state", text: emptyText }));
    return;
  }
  const week = rows.filter((r) => gbsDayLabel(r.gbs_day).days < 7).length;
  box.appendChild(el("div", { class: "gbs-upcoming-head" }, [
    el("h3", { text: `Upcoming GBS (${rows.length})` }),
    el("span", { class: "muted", text: `${week} in the next 7 days · soonest first` + (isAdminNow() ? " · tap a phone number or email to contact the parent" : "") }),
  ]));
  let day = null, group = null;
  rows.forEach((row) => {
    if (row.gbs_day !== day) {
      day = row.gbs_day;
      const label = gbsDayLabel(day);
      const count = rows.filter((r) => r.gbs_day === day).length;
      box.appendChild(el("div", { class: "gbs-day-head" + (label.days <= 1 ? " soon" : "") }, [
        el("span", { class: "gbs-when", text: label.when }),
        el("span", { text: label.date }),
        el("span", { class: "muted", text: `${count} GBS` }),
      ]));
      group = el("div", { class: "gbs-day" });
      box.appendChild(group);
    }
    group.appendChild(upcomingLeadCard(row, flags));
  });
}

// Text messages from families (CRM "new inbound text" emails) that nobody has marked done, newest first.
// Each shows the lead(s) of the parent it came from (matched by name), so staff see who it's about.
async function renderLeadMessages(leadsById, search) {
  const box = document.getElementById("leadMessages");
  if (!box) return; // an old saved copy of the page without this list
  let messages = [];
  try {
    messages = await api("/api/lead-messages");
  } catch (error) {
    messages = []; // an older saved copy of the app without this route: just no list
  }
  // The search box applies here too: the lead's name, the message, or the child on a matching lead.
  const q = String(search || "").trim().toLowerCase();
  if (q) messages = messages.filter((m) => [m.lead_name || m.from_name, m.body, ...m.leads.map((l) => l.ninja_name)].join(" ").toLowerCase().includes(q));
  setLeadsCount("messages", messages.length, true);
  box.innerHTML = "";
  if (!messages.length) {
    box.appendChild(el("div", { class: "empty-state", text: q ? "No messages match this search." : "No new messages." }));
    return;
  }
  box.appendChild(el("div", { class: "gbs-upcoming-head" }, [
    el("h3", { text: `New messages (${messages.length})` }),
    el("span", { class: "muted", text: "Texts from families, from CRM emails. Reply in the CRM, then press ✓ Done." }),
  ]));
  if (!q) {
    const doneAll = el("button", { class: "btn-secondary btn-small", type: "button", text: `✓ Mark all ${messages.length} done` });
    doneAll.addEventListener("click", async () => {
      if (!(await confirmDialog("Mark All Done", `Take all ${messages.length} message${messages.length === 1 ? "" : "s"} off this list? They are kept, just not shown.`))) return;
      try {
        await api("/api/lead-messages/done-all", { method: "POST" });
        loadLeads();
      } catch (error) {
        showBanner("leadsImportBanner", error.message, "error");
      }
    });
    box.appendChild(el("div", { class: "inq-toolbar" }, [el("span", { class: "spacer" }), doneAll]));
  }
  const grid = el("div", { class: "gbs-day" });
  messages.forEach((m) => {
    const card = el("div", { class: "gbs-card message" });
    card.appendChild(el("div", { class: "gbs-card-head" }, [
      el("div", { class: "gbs-inquiry-label" }, [
        el("span", { class: "gbs-message-tag", text: "💬 New text" }),
        el("span", { class: "muted", text: m.received ? `received ${m.received}` : "" }),
      ]),
    ]));
    // Headline: the lead's name from the CRM email ("...new inbound text in CRM from <lead>!").
    card.appendChild(el("div", { class: "gbs-who" }, [el("span", { class: "gbs-name", text: m.lead_name || m.from_name || "Name not found" })]));
    card.appendChild(el("div", { class: "gbs-message-body", text: m.body || "(no message text)" }));

    // Which lead(s) it is about
    const about = el("div", { class: "gbs-message-about" });
    if (!m.leads.length) about.appendChild(el("span", { class: "muted", text: "No lead found with this parent's name." }));
    m.leads.forEach((l) => {
      const row = leadsById.get(l.id);
      const childName = l.ninja_name && l.ninja_name !== NO_CHILD_NAME ? l.ninja_name : "Child's name not found";
      const gbs = [l.gbs_date, l.gbs_time].filter(Boolean).join(" at ");
      const btn = el("button", { class: "btn-link", type: "button", title: "Open this lead",
        text: `Lead #${l.entry_number}: ${childName}` + (gbs ? ` (GBS ${gbs})` : "") });
      if (row) btn.addEventListener("click", () => openLeadModal(row)); else btn.disabled = true;
      about.appendChild(btn);
    });
    card.appendChild(about);

    if (m.original) {
      card.appendChild(el("details", { class: "gbs-original" }, [
        el("summary", { text: "Original email" }),
        el("div", { class: "gbs-original-text", text: m.original }),
      ]));
    }
    const actions = el("div", { class: "gbs-inquiry-actions" });
    if (/^https:\/\//i.test(m.reply_link || "")) {
      actions.appendChild(el("a", { class: "btn-secondary btn-small", href: m.reply_link, target: "_blank", rel: "noopener noreferrer", text: "Reply in CRM" }));
    }
    const done = el("button", { class: "btn-primary btn-small", type: "button", title: "Dealt with: take it off this list", text: "✓ Done" });
    done.addEventListener("click", async () => {
      done.disabled = true;
      try {
        await api(`/api/lead-messages/${m.id}/done`, { method: "POST" });
        loadLeads();
      } catch (error) {
        showBanner("leadsImportBanner", error.message, "error");
        done.disabled = false;
      }
    });
    actions.appendChild(done);
    card.appendChild(actions);
    grid.appendChild(card);
  });
  box.appendChild(grid);
}

// "2026-12-02" -> "Today" / "Yesterday" / "Dec 2" (anything that isn't a date is shown as it is).
function inquiryDayLabel(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso || "");
  const day = new Date(+m[1], +m[2] - 1, +m[3]);
  const now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - day) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(day.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

// One new inquiry as a single row: who / how to reach them / what's missing / actions.
// The original email opens underneath the row.
function inquiryLeadRow(row, flags) {
  const item = el("div", { class: "inq-row" });
  const childName = row.ninja_name && row.ninja_name !== NO_CHILD_NAME ? row.ninja_name : "";

  // Select box + who it is (child, else parent, else "no name")
  const box = el("input", { type: "checkbox", class: "inq-check", title: "Select (for totem tags or delete)" });
  box.checked = leadsSelected.has(row.id);
  box.addEventListener("change", () => {
    if (box.checked) leadsSelected.add(row.id); else leadsSelected.delete(row.id);
    updateLeadsSelectionUI();
  });
  const title = el("div", { class: "inq-title" });
  if (childName) {
    title.appendChild(el("span", { class: "inq-name", text: childName }));
    if (row.age) title.appendChild(el("span", { class: "inq-age", text: `age ${row.age}` }));
  } else if (row.parent_name) {
    title.appendChild(el("span", { class: "inq-name", text: row.parent_name }));
    title.appendChild(el("span", { class: "inq-age", text: "parent" }));
  } else {
    title.appendChild(el("span", { class: "inq-name none", text: "No name in email" }));
  }
  if (row.enrolled) {
    const badge = el("button", { class: "enrolled-badge", type: "button", title: "This child is now a Ninja - open their page", text: "Enrolled" });
    badge.addEventListener("click", () => openNinjaProfile({ uid: row.ninja_uid }));
    title.appendChild(badge);
  }
  const sub = [`#${row.entry_number}`];
  if (childName && row.parent_name) sub.push(`Parent: ${row.parent_name}`);
  if (row.gbs_type) sub.push(row.gbs_type);
  if (row.gbs_date || row.gbs_time) sub.push(`Asked for ${[row.gbs_date, row.gbs_time].filter(Boolean).join(" at ")}`);
  const who = el("div", { class: "inq-who" }, [title, el("div", { class: "inq-sub", text: sub.join(" · ") })]);
  const comments = String(row.comments || "").trim();
  if (comments) who.appendChild(el("div", { class: "inq-comments", title: comments, text: `“${comments}”` }));

  // How to reach them
  const contact = el("div", { class: "inq-contact" });
  const contactLine = (value, href, dup, what) => {
    const line = el("div", { class: "inq-contact-line" }, [el("a", { href, text: value })]);
    const copy = el("button", { class: "inq-copy", type: "button", title: `Copy the ${what}`, text: "⧉" });
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(value);
        copy.textContent = "✓";
      } catch (_) {
        copy.textContent = "✗"; // the browser didn't allow copying
      }
      setTimeout(() => { copy.textContent = "⧉"; }, 1200);
    });
    line.appendChild(copy);
    if (dup) line.appendChild(el("span", { class: "inq-dup", title: `Another lead has this same ${what}`, text: "dup" }));
    return line;
  };
  if (row.phone_number) contact.appendChild(contactLine(row.phone_number, "tel:" + String(row.phone_number).replace(/[^\d+]/g, ""), flags.isDupPhone(row), "phone number"));
  if (row.email) contact.appendChild(contactLine(row.email, "mailto:" + row.email, flags.isDupEmail(row), "email"));
  if (!row.phone_number && !row.email) contact.appendChild(el("span", { class: "inq-none", text: "No phone or email" }));

  // What still has to be filled in
  const missing = [];
  if (!childName) missing.push("child's name");
  if (!row.age) missing.push("age");
  if (!row.phone_number && !row.email) missing.push("phone or email");
  if (!row.gbs_date && !row.gbs_time) missing.push("GBS date & time");
  else if (!row.gbs_date) missing.push("GBS date");
  else if (!row.gbs_time) missing.push("GBS time");
  const status = missing.length
    ? el("div", { class: "inq-missing" }, [el("b", { text: "Missing: " }), document.createTextNode(missing.join(", "))])
    : el("div", { class: "inq-ready", text: "✓ All details in" });

  // Received + actions
  const actions = el("div", { class: "inq-actions" });
  let emailBox = null;
  if (row.inquiry_email) {
    emailBox = el("div", { class: "inq-email", text: row.inquiry_email });
    emailBox.hidden = true;
    const toggle = el("button", { class: "btn-secondary btn-small inq-email-toggle", type: "button", text: "Email ▾" });
    toggle.addEventListener("click", () => {
      emailBox.hidden = !emailBox.hidden;
      toggle.textContent = emailBox.hidden ? "Email ▾" : "Email ▴";
      item.classList.toggle("open", !emailBox.hidden);
    });
    actions.appendChild(toggle);
  }
  const fill = el("button", { class: "btn-secondary btn-small", type: "button", title: "Fill in the missing details", text: "✎ Edit" });
  fill.addEventListener("click", () => openLeadModal(row));
  const done = el("button", { class: "btn-primary btn-small", type: "button", title: "Checked and filled in: move it to the normal leads", text: "✓ Mark complete" });
  done.addEventListener("click", async () => {
    if (missing.length && !(await confirmDialog("Mark Complete",
      `Still missing for ${childName || row.parent_name || "this lead"}: ${missing.join(", ")}.\n\nMark it complete anyway?`))) return;
    done.disabled = true;
    try {
      await api(`/api/leads/${row.id}/inquiry-done`, { method: "POST" });
      loadLeads();
    } catch (error) {
      showBanner("leadsImportBanner", error.message, "error");
      done.disabled = false;
    }
  });
  actions.append(fill, done);

  item.append(
    el("div", { class: "inq-when", title: row.lead_date ? `Received ${row.lead_date}` : "" }, [box, el("span", { text: inquiryDayLabel(row.lead_date) || "—" })]),
    who, contact, status, actions,
  );
  if (emailBox) item.appendChild(emailBox);
  return item;
}

// ---- Bulk tools for the New inquiries list ----
let inquiryRowIds = []; // the inquiries showing now (for Select all and the "selected" buttons)

// Our own contact details (like CENTRE_PHONES / codeninjas.com in supabase/functions/lead-inquiry/parse.js):
// an inquiry with only these has no real contact.
const isOwnPhone = (p) => { let d = String(p || "").replace(/\D/g, ""); if (d.length === 11 && d[0] === "1") d = d.slice(1); return d === "4162411411"; };
const isOwnEmail = (e) => /@(.+\.)?codeninjas\.com$/i.test(String(e || "").trim());

/** An inquiry with nothing to follow up on: no child, no parent, and no phone or email of the family's. */
function isEmptyInquiry(r) {
  const child = r.ninja_name && r.ninja_name !== NO_CHILD_NAME;
  const phone = r.phone_number && !isOwnPhone(r.phone_number);
  const email = r.email && !isOwnEmail(r.email);
  return !child && !r.parent_name && !phone && !email;
}

async function runInquiryBulk(path, body, message) {
  try {
    const result = await api(path, { method: "POST", body: JSON.stringify(body) });
    inquiryRowIds.forEach((id) => leadsSelected.delete(id));
    await loadLeads();
    updateLeadsSelectionUI();
    showBanner("leadsImportBanner", message(result), "success");
  } catch (error) {
    showBanner("leadsImportBanner", error.message, "error");
  }
}

function inquiryToolbar(rows) {
  const bar = el("div", { class: "inq-toolbar" });
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  // Select all (the ones showing)
  const all = el("input", { type: "checkbox", id: "inqSelectAll" });
  all.addEventListener("change", () => {
    inquiryRowIds.forEach((id) => { if (all.checked) leadsSelected.add(id); else leadsSelected.delete(id); });
    document.querySelectorAll("#inquiryLeads .inq-check").forEach((cb) => { cb.checked = all.checked; });
    updateLeadsSelectionUI();
  });
  bar.appendChild(el("label", { class: "inq-select-all" }, [all, document.createTextNode("Select all")]));

  // What to do with the selected ones (shown once something is ticked)
  const selected = el("span", { class: "inq-selected", id: "inqSelectedTools" });
  const doneSel = el("button", { class: "btn-primary btn-small", type: "button", text: "✓ Mark selected complete" });
  doneSel.addEventListener("click", () => {
    const ids = inquiryRowIds.filter((id) => leadsSelected.has(id));
    runInquiryBulk("/api/leads/inquiries/done", { ids }, (r) => `${plural(r.count, "inquiry")} marked complete: they are under Past & other leads now.`);
  });
  const delSel = el("button", { class: "btn-danger btn-small admin-only", type: "button", text: "Delete selected" });
  delSel.addEventListener("click", async () => {
    const ids = inquiryRowIds.filter((id) => leadsSelected.has(id));
    if (!(await confirmDialog("Delete Inquiries", `Permanently delete ${plural(ids.length, "selected inquiry")}? This cannot be undone.`))) return;
    runInquiryBulk("/api/leads/inquiries/delete", { ids }, (r) => `Deleted ${plural(r.deletedCount, "inquiry")}.`);
  });
  selected.append(el("span", { class: "inq-selected-count", id: "inqSelectedCount" }), doneSel, delSel);
  bar.appendChild(selected);

  bar.appendChild(el("span", { class: "spacer" }));

  // Open / close every original email
  const expand = el("button", { class: "btn-secondary btn-small", type: "button", text: "Open all emails" });
  expand.addEventListener("click", () => {
    const opening = expand.textContent.startsWith("Open");
    document.querySelectorAll("#inquiryLeads .inq-row:not(.inq-header)").forEach((row) => {
      const mail = row.querySelector(".inq-email");
      if (mail && mail.hidden === opening) row.querySelector(".inq-email-toggle").click();
    });
    expand.textContent = opening ? "Close all emails" : "Open all emails";
  });
  bar.appendChild(expand);

  // Clearing the whole list
  const empty = rows.filter(isEmptyInquiry);
  const menu = el("details", { class: "menu inq-clear-menu" }, [el("summary", { class: "btn-secondary btn-small", text: "Clear list ▾" })]);
  const items = el("div", { class: "menu-items" });
  const doneAll = el("button", { type: "button", text: `✓ Mark all ${rows.length} complete` });
  doneAll.addEventListener("click", async () => {
    if (!(await confirmDialog("Mark All Complete", `Move all ${plural(rows.length, "inquiry")} to Past & other leads, as they are?`))) return;
    runInquiryBulk("/api/leads/inquiries/done", { all: true }, (r) => `${plural(r.count, "inquiry")} marked complete.`);
  });
  const delEmpty = el("button", { class: "admin-only", type: "button", title: "No child, no parent, and no phone or email except our own",
    text: `Delete ${plural(empty.length, "inquiry")} with no details` });
  delEmpty.disabled = !empty.length;
  delEmpty.addEventListener("click", async () => {
    if (!(await confirmDialog("Delete Empty Inquiries", `Permanently delete ${plural(empty.length, "inquiry")} with no child, parent, ` +
      "phone or email (other than our own)? This cannot be undone.")) ) return;
    runInquiryBulk("/api/leads/inquiries/delete", { ids: empty.map((r) => r.id) }, (r) => `Deleted ${plural(r.deletedCount, "empty inquiry")}.`);
  });
  const delAll = el("button", { class: "menu-danger admin-only", type: "button", text: `Delete all ${plural(rows.length, "inquiry")}…` });
  delAll.addEventListener("click", async () => {
    if (!(await confirmDialog("Delete All Inquiries", `Permanently delete all ${plural(rows.length, "new inquiry")}? ` +
      "Leads already marked complete are not touched. This cannot be undone."))) return;
    runInquiryBulk("/api/leads/inquiries/delete", { all: true }, (r) => `Deleted ${plural(r.deletedCount, "inquiry")}.`);
  });
  items.append(doneAll, delEmpty, delAll);
  menu.appendChild(items);
  bar.appendChild(menu);
  return bar;
}

/** Keeps Select all and the "selected" buttons in step with the ticks. */
function updateInquiryToolbar() {
  const tools = document.getElementById("inqSelectedTools");
  if (!tools) return;
  const n = inquiryRowIds.filter((id) => leadsSelected.has(id)).length;
  tools.style.display = n ? "" : "none";
  document.getElementById("inqSelectedCount").textContent = `${n} selected`;
  const all = document.getElementById("inqSelectAll");
  all.checked = n > 0 && n === inquiryRowIds.length;
  all.indeterminate = n > 0 && n < inquiryRowIds.length;
}

// Leads that came in from CRM inquiry emails and haven't been checked yet, newest first.
function renderInquiryLeads(rows, flags, emptyText) {
  const box = document.getElementById("inquiryLeads");
  if (!box) return; // an old saved copy of the page without this list
  box.innerHTML = "";
  if (!rows.length) {
    inquiryRowIds = [];
    box.appendChild(el("div", { class: "empty-state", text: emptyText }));
    return;
  }
  box.appendChild(el("div", { class: "gbs-upcoming-head" }, [
    el("h3", { text: `New inquiries to follow up (${rows.length})` }),
    el("span", { class: "muted", text: "From CRM emails, newest first. Check the email, fill in what's missing, then Mark complete." }),
  ]));
  inquiryRowIds = rows.map((r) => r.id);
  box.appendChild(inquiryToolbar(rows));
  const list = el("div", { class: "inq-list" }, [
    el("div", { class: "inq-row inq-header" }, ["Received", "Who", "Contact", "Still needed", ""].map((t) => el("div", { text: t }))),
  ]);
  [...rows].sort((a, b) => b.entry_number - a.entry_number).forEach((row) => list.appendChild(inquiryLeadRow(row, flags)));
  box.appendChild(list);
  updateInquiryToolbar();
}

// ---- The parts of Leads, shown one at a time: Upcoming GBS (the default), New inquiries,
// Messages, and Past & other leads (the table, also used by Show Duplicates).
// (LEADS_VIEWS and leadsView are at the top, next to the pages.)
function applyLeadsView() {
  // A browser still holding the old page (no tabs): show every list as before and offer the update.
  if (!document.getElementById("leadsSubtabs")) {
    Object.values(LEADS_VIEWS).forEach((id) => { const box = document.getElementById(id); if (box) box.style.display = ""; });
    offerLatestVersion("the Leads tabs couldn't be shown");
    return;
  }
  Object.entries(LEADS_VIEWS).forEach(([view, id]) => { document.getElementById(id).style.display = view === leadsView ? "" : "none"; });
  document.querySelectorAll("#leadsSubtabs .leads-tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.leadsView === leadsView));
}

/** The number on a Leads tab; "attention" ones (inquiries, messages) are highlighted when not zero. */
function setLeadsCount(view, count, attention = false) {
  const badge = document.querySelector(`#leadsSubtabs [data-leads-view="${view}"] .subtab-count`);
  if (!badge) return; // old page without the tabs
  badge.textContent = String(count);
  badge.classList.toggle("attention", attention && count > 0);
}

document.querySelectorAll("#leadsSubtabs .leads-tab-btn").forEach((btn) => btn.addEventListener("click", () => {
  leadsView = btn.dataset.leadsView;
  // Show Duplicates belongs to the table; leaving the table ends it.
  if (leadsView !== "table" && leadsDuplicatesOnly) { leadsDuplicatesOnly = false; loadLeads(); }
  applyLeadsView();
}));

async function loadLeads() {
  const search = document.getElementById("leadsSearch").value;
  // Upcoming GBS first (soonest at the top), then past GBS (most recent first), then no GBS date.
  const allRows = await api("/api/leads?sort=gbs");
  let rows = search.trim() ? await api("/api/leads?sort=gbs&q=" + encodeURIComponent(search)) : allRows;
  const tbody = document.querySelector("#leadsTable tbody");
  tbody.innerHTML = "";

  // Flag leads that share a phone number or email with another lead (checked against
  // every lead, not just the ones the search shows).
  const phoneCounts = {}, emailCounts = {};
  allRows.forEach((r) => {
    const p = leadPhoneKey(r.phone_number), e = leadEmailKey(r.email);
    if (p) phoneCounts[p] = (phoneCounts[p] || 0) + 1;
    if (e) emailCounts[e] = (emailCounts[e] || 0) + 1;
  });
  // (Only admins see duplicates: they are the ones who sort them out.)
  const isDupPhone = (r) => isAdminNow() && phoneCounts[leadPhoneKey(r.phone_number)] > 1;
  const isDupEmail = (r) => emailCounts[leadEmailKey(r.email)] > 1;
  const isDuplicate = (r) => isDupPhone(r) || isDupEmail(r);

  const dupCount = allRows.filter(isDuplicate).length;
  const dupBtn = document.getElementById("showDuplicatesBtn");
  if (!dupCount) leadsDuplicatesOnly = false;
  dupBtn.textContent = leadsDuplicatesOnly ? "Show All Leads" : `Show Duplicates (${dupCount})`;
  dupBtn.classList.toggle("active", leadsDuplicatesOnly);

  // Drop selections for rows no longer visible/existing.
  const visibleIds = new Set(rows.map((r) => r.id));
  leadsSelected = new Set([...leadsSelected].filter((id) => visibleIds.has(id)));

  // Old saved copies of the leads code ignore ?sort=gbs: show the list as-is and offer the update.
  const sortedByGbs = allRows.every((r) => r.gbs_group);
  if (!sortedByGbs) offerLatestVersion("the leads list couldn't be sorted by GBS date");
  // Each part of Leads gets its own tab (applyLeadsView shows one). New inquiries stay in their tab
  // until someone marks them complete; upcoming GBS are cards; everything else is the table.
  const searching = !!search.trim();
  const flags = { isDupPhone, isDupEmail };
  const inquiries = sortedByGbs ? rows.filter((r) => r.inquiry_status === "new") : [];
  const upcoming = sortedByGbs ? rows.filter((r) => r.gbs_group === "upcoming" && r.gbs_day && !inquiries.includes(r)) : [];
  renderUpcomingLeads(upcoming, flags, searching ? "No upcoming GBS match this search." : "No GBS coming up.");
  renderInquiryLeads(inquiries, flags, searching ? "No new inquiries match this search." : "No new inquiries to follow up.");
  if (isAdminNow()) renderLeadMessages(new Map(allRows.map((r) => [r.id, r])), search);
  setLeadsCount("upcoming", upcoming.length);
  setLeadsCount("inquiries", inquiries.length, true);

  if (leadsDuplicatesOnly) {
    // Only the duplicates (of every kind), with each matching group listed together.
    const groupKey = (r) => (isDupPhone(r) ? "p" + leadPhoneKey(r.phone_number) : "e" + leadEmailKey(r.email));
    rows = rows
      .filter(isDuplicate)
      .sort((a, b) => groupKey(a).localeCompare(groupKey(b)) || a.entry_number - b.entry_number);
  } else {
    rows = rows.filter((r) => !upcoming.includes(r) && !inquiries.includes(r));
  }
  setLeadsCount("table", rows.length);
  document.getElementById("leadsEmpty").style.display = rows.length ? "none" : "block";
  document.getElementById("leadsEmpty").textContent = leadsDuplicatesOnly
    ? "No duplicates match this search."
    : searching ? "No past or other leads match this search." : "No past or undated leads.";
  applyLeadsView();
  const groupCounts = {};
  rows.forEach((r) => { groupCounts[r.gbs_group] = (groupCounts[r.gbs_group] || 0) + 1; });
  const columnCount = document.querySelectorAll("#leadsTable thead th").length;
  let lastGroup = null;

  rows.forEach((row) => {
    // A heading above each group (not in the duplicates view, which is grouped by match instead).
    if (sortedByGbs && !leadsDuplicatesOnly && row.gbs_group !== lastGroup) {
      lastGroup = row.gbs_group;
      const label = `${LEAD_GROUP_TITLES[row.gbs_group] || ""} (${groupCounts[row.gbs_group]})`;
      tbody.appendChild(el("tr", { class: "leads-group-row" }, [el("td", { colspan: String(columnCount), text: label })]));
    }

    const tr = el("tr");
    const dupPhone = isDupPhone(row);
    const dupEmail = isDupEmail(row);

    const checkbox = el("input", { type: "checkbox" });
    checkbox.checked = leadsSelected.has(row.id);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) leadsSelected.add(row.id);
      else leadsSelected.delete(row.id);
      updateLeadsSelectionUI();
    });
    tr.appendChild(el("td", {}, [checkbox]));

    [
      row.entry_number, row.ninja_name, row.parent_name, row.phone_number,
      row.email, row.age, row.gbs_type, row.staff_name, row.coding_experience,
      row.comments, row.gbs_date, row.gbs_time, row.post_gbs_follow_up,
      row.gbs_completed, row.lead_date,
    ].forEach((value, i) => {
      const td = el("td", { text: value || "", ...(i === 9 ? { class: "comments-cell" } : {}) });
      if (i === 1 && row.enrolled) {
        const badge = el("button", { class: "enrolled-badge", type: "button", title: "This child is now a Ninja - open their page", text: "Enrolled" });
        badge.addEventListener("click", () => openNinjaProfile({ uid: row.ninja_uid }));
        td.appendChild(badge);
      }
      if ((i === 3 && dupPhone) || (i === 4 && dupEmail)) {
        td.classList.add("dup-cell");
        td.title = `Another lead has this same ${i === 3 ? "phone number" : "email"}`;
        td.appendChild(el("span", { class: "dup-badge", text: "Duplicate" }));
      }
      tr.appendChild(td);
    });

    const editBtn = el("button", { class: "btn-icon btn-edit", title: "Edit", text: "\u270e" });
    editBtn.addEventListener("click", () => openLeadModal(row));

    const delBtn = el("button", { class: "btn-icon admin-only", title: "Remove (admins only)", text: "\u2716" });
    delBtn.addEventListener("click", async () => {
      const ok = await confirmDialog("Remove Entry", `Remove "${row.ninja_name}"?`);
      if (!ok) return;
      await api(`/api/leads/${row.id}`, { method: "DELETE" });
      loadLeads();
    });
    tr.appendChild(el("td", { class: "actions-cell" }, [editBtn, delBtn]));

    tbody.appendChild(tr);
  });

  document.getElementById("leadsSelectAll").checked =
    rows.length > 0 && rows.every((r) => leadsSelected.has(r.id));

  updateLeadsSelectionUI();
}

function updateLeadsSelectionUI() {
  const count = leadsSelected.size;
  document.getElementById("leadsSelectionCount").textContent =
    count > 0 ? `${count} selected` : "";
  document.getElementById("deleteSelectedLeadsBtn").style.display =
    count > 0 ? "inline-block" : "none";
  updateInquiryToolbar();
}

document.getElementById("leadsSearch").addEventListener("input", () => loadLeads());

document.getElementById("showDuplicatesBtn").addEventListener("click", () => {
  leadsDuplicatesOnly = !leadsDuplicatesOnly;
  if (leadsDuplicatesOnly) leadsView = "table"; // duplicates are shown in the table
  loadLeads();
});

document.getElementById("leadsSelectAll").addEventListener("change", (e) => {
  document.querySelectorAll("#leadsTable tbody tr").forEach((tr) => {
    const cb = tr.querySelector("input[type=checkbox]");
    if (cb) cb.checked = e.target.checked;
  });
  if (e.target.checked) {
    document.querySelectorAll("#leadsTable tbody tr").forEach((tr) => {
      const cb = tr.querySelector("input[type=checkbox]");
      if (cb) cb.dispatchEvent(new Event("change"));
    });
  } else {
    leadsSelected.clear();
    updateLeadsSelectionUI();
    document.querySelectorAll("#leadsTable tbody tr input[type=checkbox]").forEach((cb) => {
      cb.checked = false;
    });
  }
});

document.getElementById("deleteSelectedLeadsBtn").addEventListener("click", async () => {
  const count = leadsSelected.size;
  const ok = await confirmDialog(
    "Delete Selected Leads",
    `Permanently delete ${count} selected lead${count === 1 ? "" : "s"}? This cannot be undone.`
  );
  if (!ok) return;
  await api("/api/leads/bulk-delete", {
    method: "POST",
    body: JSON.stringify({ ids: [...leadsSelected] }),
  });
  leadsSelected.clear();
  loadLeads();
});

document.getElementById("deleteAllLeadsBtn").addEventListener("click", async () => {
  const ok = await confirmDialog(
    "Delete ALL Leads",
    "This permanently deletes every lead entry in the system. This cannot be undone. Are you sure?"
  );
  if (!ok) return;
  const ok2 = await confirmDialog(
    "Are you REALLY sure?",
    "Last check - this deletes everything in the Leads table. Continue?"
  );
  if (!ok2) return;
  await api("/api/leads/bulk-delete", { method: "POST", body: JSON.stringify({ all: true }) });
  leadsSelected.clear();
  loadLeads();
});

// ---- Print Totem Tags ----

document.getElementById("printTotemTagsBtn").addEventListener("click", async () => {
  hideBanner("leadsImportBanner");

  let payload;
  let count;

  if (leadsSelected.size > 0) {
    payload = { ids: [...leadsSelected] };
    count = leadsSelected.size;
  } else {
    const ok = await confirmDialog(
      "Print Totem Tags",
      isAdminNow()
        ? "Nothing is selected, so this will print a tag for every Ninja currently in the Leads list. Continue?"
        : "Nothing is selected, so this will print a tag for every upcoming GBS. Continue?"
    );
    if (!ok) return;
    payload = { all: true };
  }

  try {
    const result = await api("/api/leads/totem-tags", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    showBanner(
      "leadsImportBanner",
      `Generated ${result.count} totem tag${result.count === 1 ? "" : "s"}. Downloading...`,
      "success"
    );
    openDownload(result);
  } catch (error) {
    showBanner("leadsImportBanner", error.message, "error");
  }
});

// ---- Import CSV (Leads) ----

document.getElementById("importLeadsBtn").addEventListener("click", () => {
  document.getElementById("importLeadsFile").click();
});

document.getElementById("importLeadsFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  hideBanner("leadsImportBanner");

  try {
    const result = await apiUpload("/api/leads/import", file);
    showImportResult("leadsImportBanner", result, "imported");
    if (result.successCount > 0) loadLeads();
  } catch (error) {
    showBanner("leadsImportBanner", error.message, "error");
  } finally {
    e.target.value = "";
  }
});

// ---- Add Lead modal ----

function buildLeadForm(row) {
  const container = document.getElementById("leadFormFields");
  container.innerHTML = "";

  LEAD_FIELD_DEFS.forEach((field) => {
    const wrap = el("div", { class: "field" + (field.full ? " full" : "") });
    wrap.appendChild(el("label", { for: "lf_" + field.id, text: field.title }));

    const current = row ? (row[field.id] || "") : "";

    let input;
    if (field.type === "select") {
      input = el("select", { id: "lf_" + field.id });
      input.appendChild(el("option", { value: "", text: "-- Select --" }));
      const options = (settings[field.settingsKey] || []).slice();
      // Keep an existing value even if it's no longer in the Settings list.
      if (current && !options.includes(current)) options.push(current);
      options.forEach((opt) => {
        input.appendChild(el("option", { value: opt, text: opt }));
      });
      input.value = current;
    } else {
      input = el("input", { type: "text", id: "lf_" + field.id });
      input.value = current;
    }

    wrap.appendChild(input);
    container.appendChild(wrap);
  });
}

function openLeadModal(row) {
  if (!isAdminNow()) return; // regular accounts only look at upcoming GBS
  // Called as a click handler it receives an Event, not a row.
  row = row && row.id !== undefined ? row : null;
  editingLeadId = row ? row.id : null;
  document.getElementById("leadModalTitle").textContent = row ? "Edit Ninja Entry" : "Add Ninja Entry";
  document.getElementById("leadModalSubmit").textContent = row ? "Save Changes" : "Add Entry";
  buildLeadForm(row);
  hideBanner("leadFormError");
  document.getElementById("leadModalOverlay").classList.add("open");
}

function closeLeadModal() {
  document.getElementById("leadModalOverlay").classList.remove("open");
}

document.getElementById("addLeadBtn").addEventListener("click", () => openLeadModal(null));
document.getElementById("leadModalCancel").addEventListener("click", closeLeadModal);

document.getElementById("leadModalSubmit").addEventListener("click", async () => {
  const data = {};
  LEAD_FIELD_DEFS.forEach((field) => {
    data[field.id] = document.getElementById("lf_" + field.id).value;
  });

  const btn = document.getElementById("leadModalSubmit");
  btn.disabled = true;

  try {
    if (editingLeadId) {
      await api(`/api/leads/${editingLeadId}`, { method: "PUT", body: JSON.stringify(data) });
    } else {
      try {
        await api("/api/leads", { method: "POST", body: JSON.stringify(data) });
      } catch (error) {
        if (error.status !== 409) throw error;
        const ok = await confirmDialog("Possible Duplicate", error.message + "\n\nAdd this entry anyway?");
        if (!ok) return;
        await api("/api/leads", { method: "POST", body: JSON.stringify({ ...data, allow_duplicate: true }) });
      }
    }
    closeLeadModal();
    loadLeads();
  } catch (error) {
    showBanner("leadFormError", error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

// ---- Bulk Add Leads modal ----

function openBulkLeadModal() {
  document.getElementById("bulkLeadOrder").textContent =
    "Column order: " + LEAD_FIELD_DEFS.map((f) => f.title).join(" \u2192 ");
  document.getElementById("bulkLeadText").value = "";
  hideBanner("bulkLeadBanner");
  document.getElementById("bulkLeadModalOverlay").classList.add("open");
}

document.getElementById("bulkAddLeadsBtn").addEventListener("click", openBulkLeadModal);
document.getElementById("bulkLeadCancel").addEventListener("click", () => {
  document.getElementById("bulkLeadModalOverlay").classList.remove("open");
});

document.getElementById("bulkLeadSubmit").addEventListener("click", async () => {
  const text = document.getElementById("bulkLeadText").value;
  const btn = document.getElementById("bulkLeadSubmit");
  btn.disabled = true;

  try {
    const result = await api("/api/leads/bulk", { method: "POST", body: JSON.stringify({ text }) });
    showImportResult("bulkLeadBanner", result, "added");
    if (result.successCount > 0) {
      document.getElementById("bulkLeadText").value = "";
      loadLeads();
    }
  } catch (error) {
    showBanner("bulkLeadBanner", error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

// ================================================================
// BELTS
// ================================================================

async function loadBelts() {
  const search = document.getElementById("beltsSearch").value;
  const rows = await api("/api/belts?q=" + encodeURIComponent(search));
  beltsRowsCache = rows;
  const tbody = document.querySelector("#beltsTable tbody");
  tbody.innerHTML = "";

  document.getElementById("beltsEmpty").style.display = rows.length ? "none" : "block";

  const visibleIds = new Set(rows.map((r) => r.id));
  beltsSelected = new Set([...beltsSelected].filter((id) => visibleIds.has(id)));

  rows.forEach((row) => {
    const tr = el("tr");

    const checkbox = el("input", { type: "checkbox" });
    checkbox.checked = beltsSelected.has(row.id);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) beltsSelected.add(row.id);
      else beltsSelected.delete(row.id);
      updateBeltsSelectionUI();
    });
    tr.appendChild(el("td", {}, [checkbox]));

    tr.appendChild(el("td", {}, [ninjaLink(row.name, row.ninja_uid)]));
    [row.old_belt, row.new_belt, (row.created_at || "").slice(0, 10)]
      .forEach((value) => tr.appendChild(el("td", { text: value || "" })));

    const actions = [];
    if (certificateBeltsForEntry(row).length) {
      const certBtn = el("button", { class: "btn-icon", title: "Print certificate(s)", text: "\ud83c\udf93" });
      certBtn.addEventListener("click", () => openBeltCertModal(row));
      actions.push(certBtn);
    }

    const editBtn = el("button", { class: "btn-icon btn-edit", title: "Edit", text: "\u270e" });
    editBtn.addEventListener("click", () => openBeltModal(row));

    const delBtn = el("button", { class: "btn-icon", title: "Remove", text: "\u2716" });
    delBtn.addEventListener("click", async () => {
      const ok = await confirmDialog("Remove Entry", `Remove this entry for "${row.name}"?`);
      if (!ok) return;
      await api(`/api/belts/${row.id}`, { method: "DELETE" });
      loadBelts();
    });
    tr.appendChild(el("td", { class: "actions-cell" }, [...actions, editBtn, delBtn]));

    tbody.appendChild(tr);
  });

  document.getElementById("beltsSelectAll").checked =
    rows.length > 0 && rows.every((r) => beltsSelected.has(r.id));

  updateBeltsSelectionUI();
}

function updateBeltsSelectionUI() {
  const count = beltsSelected.size;
  document.getElementById("beltsSelectionCount").textContent =
    count > 0 ? `${count} selected` : "";
  document.getElementById("deleteSelectedBeltsBtn").style.display =
    count > 0 ? "inline-block" : "none";
}

document.getElementById("beltsSearch").addEventListener("input", () => loadBelts());

document.getElementById("beltsSelectAll").addEventListener("change", (e) => {
  if (e.target.checked) {
    document.querySelectorAll("#beltsTable tbody tr input[type=checkbox]").forEach((cb) => {
      cb.checked = true;
      cb.dispatchEvent(new Event("change"));
    });
  } else {
    beltsSelected.clear();
    updateBeltsSelectionUI();
    document.querySelectorAll("#beltsTable tbody tr input[type=checkbox]").forEach((cb) => {
      cb.checked = false;
    });
  }
});

document.getElementById("deleteSelectedBeltsBtn").addEventListener("click", async () => {
  const count = beltsSelected.size;
  const ok = await confirmDialog(
    "Delete Selected Belt Entries",
    `Permanently delete ${count} selected entr${count === 1 ? "y" : "ies"}? This cannot be undone.`
  );
  if (!ok) return;
  await api("/api/belts/bulk-delete", {
    method: "POST",
    body: JSON.stringify({ ids: [...beltsSelected] }),
  });
  beltsSelected.clear();
  loadBelts();
});

document.getElementById("deleteAllBeltsBtn").addEventListener("click", async () => {
  const ok = await confirmDialog(
    "Delete ALL Belt Entries",
    "This permanently deletes every belt entry in the system. This cannot be undone. Are you sure?"
  );
  if (!ok) return;
  const ok2 = await confirmDialog(
    "Are you REALLY sure?",
    "Last check - this deletes everything in the Belt-ups listle. Continue?"
  );
  if (!ok2) return;
  await api("/api/belts/bulk-delete", { method: "POST", body: JSON.stringify({ all: true }) });
  beltsSelected.clear();
  loadBelts();
});

document.getElementById("printTotemTagsBeltsBtn").addEventListener("click", () => {
  printTotemTagsForNames(
    beltsRowsCache.filter((r) => beltsSelected.has(r.id)).map((r) => r.name),
    beltsRowsCache.map((r) => r.name),
    "beltsImportBanner",
    "the Belts list"
  );
});

// ---- Import CSV (Belts) ----

document.getElementById("importBeltsBtn").addEventListener("click", () => {
  document.getElementById("importBeltsFile").click();
});

document.getElementById("importBeltsFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  hideBanner("beltsImportBanner");

  try {
    const result = await apiUpload("/api/belts/import", file);
    if (result.preview) {
      // A MyStudio belt / rank list: reviewed in the same window as the Active Ninjas import.
      openRosterReview(result, "beltsImportBanner");
      return;
    }
    showImportResult("beltsImportBanner", result, "imported");
    if (result.successCount > 0) loadBelts();
  } catch (error) {
    showBanner("beltsImportBanner", error.message, "error");
  } finally {
    e.target.value = "";
  }
});

function buildBeltForm(row) {
  const container = document.getElementById("beltFormFields");
  container.innerHTML = "";

  const nameWrap = el("div", { class: "field full" });
  nameWrap.appendChild(el("label", { for: "bf_name", text: "Name" }));
  const nameInput = el("input", { type: "text", id: "bf_name" });
  nameInput.value = row ? row.name || "" : "";
  nameWrap.appendChild(nameInput);
  container.appendChild(nameWrap);

  ["old_belt", "new_belt"].forEach((id) => {
    const wrap = el("div", { class: "field" });
    wrap.appendChild(el("label", { for: "bf_" + id, text: id === "old_belt" ? "Old Belt" : "New Belt" }));
    const select = el("select", { id: "bf_" + id });
    select.appendChild(el("option", { value: "", text: "-- Select --" }));
    const current = row ? row[id] || "" : "";
    const options = (settings.belt_options || []).slice();
    if (current && !options.includes(current)) options.push(current);
    options.forEach((opt) => {
      select.appendChild(el("option", { value: opt, text: opt }));
    });
    select.value = current;
    wrap.appendChild(select);
    container.appendChild(wrap);
  });
}

function openBeltModal(row) {
  row = row && row.id !== undefined ? row : null;
  editingBeltId = row ? row.id : null;
  document.getElementById("beltModalTitle").textContent = row ? "Edit Belt Entry" : "Add Belt Entry";
  document.getElementById("beltModalSubmit").textContent = row ? "Save Changes" : "Add Entry";
  buildBeltForm(row);
  hideBanner("beltFormError");
  document.getElementById("beltModalOverlay").classList.add("open");
}

document.getElementById("addBeltBtn").addEventListener("click", () => openBeltModal(null));
document.getElementById("beltModalCancel").addEventListener("click", () => {
  document.getElementById("beltModalOverlay").classList.remove("open");
});

document.getElementById("beltModalSubmit").addEventListener("click", async () => {
  const data = {
    name: document.getElementById("bf_name").value,
    old_belt: document.getElementById("bf_old_belt").value,
    new_belt: document.getElementById("bf_new_belt").value,
  };

  const btn = document.getElementById("beltModalSubmit");
  btn.disabled = true;

  try {
    if (editingBeltId) {
      await api(`/api/belts/${editingBeltId}`, { method: "PUT", body: JSON.stringify(data) });
    } else {
      const added = await api("/api/belts", { method: "POST", body: JSON.stringify(data) });
      const moved = (added && added.beltsUpdated) || [];
      if (moved.length) {
        showBanner("beltsImportBanner", "Active Ninjas belt updated: " +
          moved.map((f) => (f.was ? `${f.name} (${f.was} \u2192 ${f.belt})` : `${f.name} (${f.belt})`)).join(", "), "success");
      }
    }
    document.getElementById("beltModalOverlay").classList.remove("open");
    loadBelts();
  } catch (error) {
    showBanner("beltFormError", error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

const PRINTED_NOTE = "They are marked as printed; press \u2713 Given on Rewards owed once each one is handed out.";

// ---- Print certificates for one belt entry ----
// Same rule as getOutstandingCertificates: one certificate per belt completed,
// so Yellow -> Green covers Yellow and Orange.

let beltCertRow = null;

function normalizeBelt(belt) {
  return String(belt || "").trim().toLowerCase().replace(/\s+belts?$/, "").trim();
}

function certificateBeltsForEntry(row) {
  const order = (settings.belt_options || []).map(normalizeBelt).filter(Boolean);
  const oldIndex = order.indexOf(normalizeBelt(row.old_belt));
  const newIndex = order.indexOf(normalizeBelt(row.new_belt));
  if (oldIndex < 0 || newIndex <= oldIndex) return [];
  return order.slice(oldIndex, newIndex).map(formatBeltName);
}

// Opens the certificate picker for one Ninja. Owed certificates start ticked; ones already
// printed are listed too, so a lost certificate can be printed again.
// opts: { bannerId: where errors/success go, intro: text above the list, onDone: after printing }
async function openCertPicker(name, belts, opts) {
  hideBanner(opts.bannerId);
  let outstanding;
  try {
    outstanding = await api("/api/certificates/outstanding");
  } catch (error) {
    showBanner(opts.bannerId, error.message, "error");
    return;
  }
  const owed = new Set(outstanding
    .filter((item) => personKey(item.name) === personKey(name))
    .map((item) => item.belt));

  beltCertRow = { name, bannerId: opts.bannerId, onDone: opts.onDone };
  document.getElementById("beltCertModalTitle").textContent = `Print Certificates - ${name}`;
  document.getElementById("beltCertIntro").textContent =
    opts.intro || "One certificate per belt completed. Tick the ones to print.";
  const container = document.getElementById("beltCertOptions");
  container.innerHTML = "";
  belts.forEach((belt) => {
    const checkbox = el("input", { type: "checkbox", value: belt });
    checkbox.checked = owed.has(belt);
    const text = owed.has(belt) ? `${belt} Belt` : `${belt} Belt (already printed)`;
    container.appendChild(el("label", {}, [checkbox, el("span", { text })]));
  });
  hideBanner("beltCertError");
  document.getElementById("beltCertModalOverlay").classList.add("open");
}

function openBeltCertModal(row) {
  return openCertPicker(row.name, certificateBeltsForEntry(row), { bannerId: "beltsImportBanner" });
}

document.getElementById("beltCertCancel").addEventListener("click", () => {
  document.getElementById("beltCertModalOverlay").classList.remove("open");
});

document.getElementById("beltCertSubmit").addEventListener("click", async () => {
  const belts = [...document.querySelectorAll("#beltCertOptions input:checked")].map((cb) => cb.value);
  if (!belts.length) {
    showBanner("beltCertError", "Tick at least one certificate to print.", "error");
    return;
  }
  const btn = document.getElementById("beltCertSubmit");
  btn.disabled = true;
  try {
    const result = await api("/api/certificates/generate", {
      method: "POST",
      body: JSON.stringify({ name: beltCertRow.name, belts }),
    });
    document.getElementById("beltCertModalOverlay").classList.remove("open");
    showBanner(beltCertRow.bannerId, `Generated ${result.count} certificate(s) for ${beltCertRow.name}. Downloading... ` + PRINTED_NOTE, "success");
    openDownload(result);
    if (beltCertRow.onDone) beltCertRow.onDone();
  } catch (error) {
    showBanner("beltCertError", error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

// ---- Bulk Add Belts modal ----

document.getElementById("bulkAddBeltsBtn").addEventListener("click", () => {
  document.getElementById("bulkBeltText").value = "";
  hideBanner("bulkBeltBanner");
  document.getElementById("bulkBeltModalOverlay").classList.add("open");
});

document.getElementById("bulkBeltCancel").addEventListener("click", () => {
  document.getElementById("bulkBeltModalOverlay").classList.remove("open");
});

document.getElementById("bulkBeltSubmit").addEventListener("click", async () => {
  const text = document.getElementById("bulkBeltText").value;
  const btn = document.getElementById("bulkBeltSubmit");
  btn.disabled = true;

  try {
    const result = await api("/api/belts/bulk", { method: "POST", body: JSON.stringify({ text }) });
    showImportResult("bulkBeltBanner", result, "added");
    if (result.successCount > 0) {
      document.getElementById("bulkBeltText").value = "";
      loadBelts();
    }
  } catch (error) {
    showBanner("bulkBeltBanner", error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

// ================================================================
// REWARDS
// ================================================================

const REWARD_COLUMNS = [
  ["ninja_bucks_remaining", "ninja_bucks"],
  ["prints_remaining", "prints"],
  ["certificates_remaining", "certificates"],
  ["belts_remaining", "belts"],
];

const OVERALL_LABELS = {
  ninja_bucks: "Ninja Bucks",
  prints: "3D Prints",
  certificates: "Certificates",
  belts: "New Belts",
};

// The day picker: "Every day", then each day with how many Ninjas come in. Keeps the current pick.
function fillRewardsDays(days) {
  const select = document.getElementById("rewardsDay");
  const picked = select.value;
  select.innerHTML = "";
  select.appendChild(el("option", { value: "", text: "Every day" }));
  days.forEach(({ day, ninjas }) => select.appendChild(el("option", { value: day, text: `${day} (${ninjas})` })));
  select.value = days.some((d) => d.day === picked) ? picked : "";
}

async function loadRewards() {
  hideBanner("rewardsBanner");
  const picked = document.getElementById("rewardsDay").value;
  const [summary, byDay, printed] = await Promise.all([
    api("/api/rewards/summary"),
    api(`/api/rewards/by-day${picked ? `?day=${encodeURIComponent(picked)}` : ""}`),
    api("/api/certificates/printed"),
  ]);
  fillRewardsDays(byDay.days);
  const day = document.getElementById("rewardsDay").value ? byDay : null;
  renderPrintedCertificates(printed, day);

  const totalsContainer = document.getElementById("rewardsTotals");
  totalsContainer.innerHTML = "";
  const caughtUp = document.getElementById("rewardsDayCaughtUp");
  caughtUp.style.display = "none";

  if (day) {
    renderDayRewards(day, totalsContainer, caughtUp);
    return;
  }

  const levelsCard = el("div", { class: "totals-card" });
  levelsCard.appendChild(el("div", { class: "totals-card-label", text: "Levels Progressed" }));
  levelsCard.appendChild(el("div", { class: "totals-card-value", text: String(summary.overall.levels_progressed) }));
  totalsContainer.appendChild(levelsCard);

  Object.keys(OVERALL_LABELS).forEach((field) => {
    const data = summary.overall[field];
    const card = el("div", { class: "totals-card" });
    card.appendChild(el("div", { class: "totals-card-label", text: OVERALL_LABELS[field] }));
    card.appendChild(el("div", { class: "totals-card-value", text: String(data.remaining) }));
    let sub = `${data.given} given / ${data.earned} earned`;
    if (field === "certificates" && data.printed) sub = `${data.printed} printed, not handed out · ` + sub;
    card.appendChild(el("div", { class: "totals-card-sub", text: sub }));
    totalsContainer.appendChild(card);
  });

  renderRewardRows(summary.rows, "Everyone is all caught up - nothing outstanding.");
}

// One day picked: cards total what that day's Ninjas are owed; the table lists just them.
function renderDayRewards(day, totalsContainer, caughtUp) {
  const card = (label, value, sub) => el("div", { class: "totals-card" }, [
    el("div", { class: "totals-card-label", text: label }),
    el("div", { class: "totals-card-value", text: String(value) }),
    el("div", { class: "totals-card-sub", text: sub }),
  ]);
  totalsContainer.appendChild(card(`${day.day} Ninjas owed`, day.owed_count, `of ${day.attending} who come in`));
  Object.keys(OVERALL_LABELS).forEach((field) => {
    const printed = field === "certificates" && day.totals.certificates_printed;
    totalsContainer.appendChild(card(OVERALL_LABELS[field], day.totals[field],
      printed ? `owed on ${day.day} · ${printed} printed` : `owed on ${day.day}`));
  });

  const nothingOwed = day.ninjas.filter((n) => !n.owed).map((n) => n.name);
  if (nothingOwed.length) {
    caughtUp.textContent = `Also in on ${day.day}, nothing owed: ${nothingOwed.join(", ")}.`;
    caughtUp.style.display = "block";
  }
  renderRewardRows(day.rows, day.attending
    ? `Every ${day.day} Ninja is all caught up - nothing outstanding.`
    : `No Ninjas have a class on ${day.day}.`);
}

function renderRewardRows(allRows, nothingText) {
  const tbody = document.querySelector("#rewardsTable tbody");
  tbody.innerHTML = "";

  const search = document.getElementById("rewardsSearch").value;
  const rows = allRows.filter((row) =>
    matchesSearch([row.name, row.progression, ...(row.time_slots || []), ...REWARD_COLUMNS.map(([key]) => row[key])], search));
  const empty = document.getElementById("rewardsEmpty");
  empty.style.display = rows.length ? "none" : "block";
  empty.textContent = allRows.length ? "No rewards match this search." : nothingText;

  rewardsRowsCache = rows;

  rows.forEach((row) => {
    const tr = el("tr");
    const nameCell = el("td", {}, [ninjaLink(row.name)]);
    // With a day picked, show when they come in that day.
    if (row.time_slots && row.time_slots.length) {
      nameCell.appendChild(el("div", { class: "muted", text: row.time_slots.join(", ") }));
    }
    tr.appendChild(nameCell);
    tr.appendChild(el("td", { text: row.progression }));
    REWARD_COLUMNS.forEach(([key]) => {
      const td = el("td", { class: row[key] ? "" : "zero", text: String(row[key]) });
      if (key === "certificates_remaining" && row.certificates_printed) {
        td.appendChild(el("div", { class: "cert-printed-note", text: `${row.certificates_printed} printed` }));
      }
      tr.appendChild(td);
    });

    const actionsCell = el("td");
    const giveBtn = el("button", { class: "btn-icon", title: `Give rewards to ${row.name}`, text: "🎁" });
    giveBtn.addEventListener("click", () => openGiveRewards(row.name, row));
    actionsCell.appendChild(giveBtn);
    if (row.certificates_remaining > row.certificates_printed) {
      const certBtn = el("button", { class: "btn-icon", title: "Print certificate(s)", text: "\ud83c\udf93" });
      certBtn.addEventListener("click", () => generateCertificateForRow(row));
      actionsCell.appendChild(certBtn);
    }
    tr.appendChild(actionsCell);

    tbody.appendChild(tr);
  });
}

// Certificates printed but not handed out yet (only that day's Ninjas when a day is picked).
let certReadyShown = []; // the printed certificates in the list right now (Clear all removes these)
function renderPrintedCertificates(printed, day) {
  const box = document.getElementById("certReady");
  const list = document.getElementById("certReadyList");
  const names = day ? new Set(day.rows.map((r) => personKey(r.name))) : null;
  const shown = names ? printed.filter((c) => names.has(personKey(c.name))) : printed;
  certReadyShown = shown;
  box.style.display = shown.length ? "" : "none";
  document.getElementById("certReadyCount").textContent = String(shown.length);
  list.innerHTML = "";
  shown.forEach((c) => {
    const btn = el("button", { class: "btn-secondary btn-small", type: "button", title: `Mark ${c.belt} certificate as handed out to ${c.name}`, text: "\u2713 Given" });
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await api("/api/certificates/given", { method: "POST", body: JSON.stringify({ items: [{ name: c.name, belt: c.belt }] }) });
        showBanner("rewardsBanner", `${c.belt} Belt certificate marked as given to ${c.name}.`, "success");
        loadRewards();
      } catch (error) {
        showBanner("rewardsBanner", error.message, "error");
        btn.disabled = false;
      }
    });
    const remove = el("button", { class: "btn-icon", type: "button", title: `Not printed after all (lost or thrown out): take the ${c.belt} certificate for ${c.name} off this list`, text: "✖" });
    remove.addEventListener("click", async () => {
      const ok = await confirmDialog("Remove printed certificate",
        `Take ${c.name}'s ${c.belt} Belt certificate off the printed list? It goes back to "to print", so it can be printed fresh.`);
      if (!ok) return;
      try {
        await api("/api/certificates/unprinted", { method: "POST", body: JSON.stringify({ items: [{ name: c.name, belt: c.belt }] }) });
        showBanner("rewardsBanner", `${c.name}'s ${c.belt} Belt certificate is back on the to-print list.`, "success");
        loadRewards();
      } catch (error) {
        showBanner("rewardsBanner", error.message, "error");
      }
    });
    list.appendChild(el("div", { class: "cert-ready-item" }, [
      el("div", {}, [ninjaLink(c.name), el("div", { class: "muted", text: `${c.belt} Belt · printed ${c.date}` })]),
      el("div", { class: "cert-ready-actions" }, [btn, remove]),
    ]));
  });
}

// Start fresh: every printed certificate shown (that day's, when a day is picked) goes back to "to print".
document.getElementById("certReadyClearBtn").addEventListener("click", async () => {
  const items = certReadyShown.map((c) => ({ name: c.name, belt: c.belt }));
  if (!items.length) return;
  const day = document.getElementById("rewardsDay").value;
  const ok = await confirmDialog("Clear printed certificates",
    `Take all ${items.length} certificate${items.length === 1 ? "" : "s"} off the printed list${day ? ` (${day}'s Ninjas)` : ""}? ` +
    "They go back to \"to print\" so they can be printed fresh. Certificates already given are not changed.");
  if (!ok) return;
  try {
    const result = await api("/api/certificates/unprinted", { method: "POST", body: JSON.stringify({ items }) });
    showBanner("rewardsBanner", `${result.removed} certificate${result.removed === 1 ? " is" : "s are"} back on the to-print list.`, "success");
    loadRewards();
  } catch (error) {
    showBanner("rewardsBanner", error.message, "error");
  }
});

document.getElementById("refreshRewardsBtn").addEventListener("click", loadRewards);
document.getElementById("rewardsSearch").addEventListener("input", () => loadRewards());
document.getElementById("rewardsDay").addEventListener("change", () => loadRewards());

document.getElementById("printTotemTagsRewardsBtn").addEventListener("click", () => {
  printTotemTagsForNames(
    [],
    rewardsRowsCache.map((r) => r.name),
    "rewardsBanner",
    "the Rewards list"
  );
});

async function generateCertificateForRow(row) {
  hideBanner("rewardsBanner");
  try {
    const outstanding = await api("/api/certificates/outstanding");
    const belts = outstanding
      .filter((item) => item.name === row.name)
      .map((item) => item.belt);

    if (belts.length === 0) {
      showBanner("rewardsBanner", `No outstanding certificates found for ${row.name}.`, "error");
      return;
    }

    const result = await api("/api/certificates/generate", {
      method: "POST",
      body: JSON.stringify({ name: row.name, belts }),
    });

    showBanner("rewardsBanner", `Generated ${result.count} certificate(s) for ${row.name}. Downloading... ` + PRINTED_NOTE, "success");
    openDownload(result);
    loadRewards();
  } catch (error) {
    showBanner("rewardsBanner", error.message, "error");
  }
}

document.getElementById("generateAllCertsBtn").addEventListener("click", async () => {
  hideBanner("rewardsBanner");
  try {
    const result = await api("/api/certificates/generate", {
      method: "POST",
      body: JSON.stringify({ generate_all: true }),
    });
    showBanner("rewardsBanner", `Generated ${result.count} certificate(s). Downloading... ` + PRINTED_NOTE, "success");
    openDownload(result);
    loadRewards();
  } catch (error) {
    showBanner("rewardsBanner", error.message, "error");
  }
});

// ---- Give Rewards modal ----

const GIVE_FIELDS = ["ninja_bucks", "prints", "certificates", "belts"];

// name/row are set when opened from a Ninja's row: the name is filled in and what they are
// still owed is shown under each box.
function openGiveRewards(name, row) {
  document.getElementById("gr_names").value = name || "";
  GIVE_FIELDS.forEach((field) => {
    document.getElementById("gr_" + field).value = "0";
    document.getElementById("gr_owed_" + field).textContent = !row ? "" :
      `${row[field + "_remaining"]} owed` + (field === "certificates" && row.certificates_printed ? ` (${row.certificates_printed} printed)` : "");
  });
  hideBanner("giveRewardsError");
  document.getElementById("giveRewardsModalOverlay").classList.add("open");
}

document.getElementById("giveRewardsBtn").addEventListener("click", () => openGiveRewards());

document.getElementById("giveRewardsCancel").addEventListener("click", () => {
  document.getElementById("giveRewardsModalOverlay").classList.remove("open");
});

document.getElementById("giveRewardsSubmit").addEventListener("click", async () => {
  const names = document.getElementById("gr_names").value
    .split(",").map((n) => n.trim()).filter(Boolean);

  const payload = { names };
  GIVE_FIELDS.forEach((field) => {
    payload[field] = Number(document.getElementById("gr_" + field).value || 0);
  });

  const btn = document.getElementById("giveRewardsSubmit");
  btn.disabled = true;

  try {
    // Certificates here are ones handed out; printing (or reprinting a lost one) is the 🎓 button.
    await api("/api/rewards/give", { method: "POST", body: JSON.stringify(payload) });
    document.getElementById("giveRewardsModalOverlay").classList.remove("open");
    loadRewards();
  } catch (error) {
    showBanner("giveRewardsError", error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

// ================================================================
// REWARD HISTORY
// ================================================================

async function loadHistory() {
  const all = await api("/api/rewards/history");
  const search = document.getElementById("historySearch").value;
  const rows = all.filter((row) =>
    matchesSearch([row.date, row.name, row.reward_type, row.amount, row.details, row.entry_type], search));
  const tbody = document.querySelector("#historyTable tbody");
  tbody.innerHTML = "";

  const empty = document.getElementById("historyEmpty");
  empty.style.display = rows.length ? "none" : "block";
  empty.textContent = all.length ? "No rewards match this search." : "No rewards have been recorded yet.";

  rows.forEach((row) => {
    const tr = el("tr");
    tr.appendChild(el("td", { text: row.date || "" }));
    tr.appendChild(el("td", {}, [ninjaLink(row.name, row.ninja_uid)]));
    [row.reward_type, row.amount, row.details, row.entry_type]
      .forEach((value) => tr.appendChild(el("td", { text: value || "" })));

    const delBtn = el("button", { class: "btn-icon", title: "Undo this transaction", text: "\u2716" });
    delBtn.addEventListener("click", async () => {
      const ok = await confirmDialog(
        "Undo Reward",
        `Remove this "${row.reward_type}" (${row.amount}) transaction for ${row.name}? This will make it owed again.`
      );
      if (!ok) return;
      await api(`/api/rewards/history/${row.id}`, { method: "DELETE" });
      loadHistory();
    });
    tr.appendChild(el("td", {}, [delBtn]));

    tbody.appendChild(tr);
  });
}

document.getElementById("clearCertificatesBtn").addEventListener("click", async () => {
  const ok = await confirmDialog(
    "Remove All Certificates",
    "Remove every certificate record (printed and given) from Reward History? All certificates will show as owed and not printed again. This cannot be undone."
  );
  if (!ok) return;
  try {
    const result = await api("/api/rewards/history/clear-certificates", { method: "POST" });
    showBanner("historyBanner", `Removed ${result.deleted} certificate transaction(s).`, "success");
  } catch (error) {
    showBanner("historyBanner", error.message, "error");
  }
  loadHistory();
});

document.getElementById("refreshHistoryBtn").addEventListener("click", loadHistory);
document.getElementById("historySearch").addEventListener("input", () => loadHistory());

// ================================================================
// 3D PRINT QUEUE (Belts & Rewards -> 3D print queue; rules in js/api/prints.js)
// ================================================================

let printsView = "queued";   // "queued" | "to_give" | "for_sale" | "given"
let saleFor = null;          // the print in the "put up for sale" window
let sellFor = null;          // the print in the "sell" window
let editingPrint = null;     // the print in the add/edit window (null = adding)
let addingForSale = false;   // adding straight to "for sale" (no Ninja, a price instead)
let printedFor = null;       // the print in the "mark as printed" window
const PRINT_FILE_LIMIT = 2 * 1024 * 1024; // same as MAX_FILE_BYTES in js/lib/print_queue.js

const todayInput = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const printSizeText = (bytes) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} bytes`;
const printTitle = (p) => p.description || p.file_name || "3D print";
const printFor = (p) => (p.name ? ` for ${p.name}` : ""); // added straight to "for sale": printed for nobody
const bucks = (n) => `${n} Ninja Buck${Number(n) === 1 ? "" : "s"}`;

// Saves a print's file to the computer.
async function downloadPrintFile(print, bannerId) {
  try {
    saveBase64File(await api(`/api/prints/${print.id}/file`), "model");
  } catch (error) {
    showBanner(bannerId, error.message, "error");
  }
}

// file: { file_name, file_data (base64) }. Always saved as a download, never opened in the page.
function saveBase64File(file, fallbackName) {
  const raw = atob(file.file_data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const link = el("a", { href: url, download: file.file_name || fallbackName });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// The link and/or file of a print, as small buttons.
function printModelCell(print, bannerId) {
  const cell = el("div", { class: "print-model" });
  if (print.model_link) {
    let host = print.model_link;
    try { host = new URL(print.model_link).hostname.replace(/^www\./, ""); } catch (_) { /* shown as is */ }
    cell.appendChild(el("a", { href: print.model_link, target: "_blank", rel: "noopener noreferrer", title: print.model_link, text: `🔗 ${host}` }));
  }
  if (print.has_file) {
    const btn = el("button", { class: "link-btn", type: "button", title: "Save the model file", text: `⬇ ${print.file_name} (${printSizeText(print.file_size || 0)})` });
    btn.addEventListener("click", async () => {
      btn.disabled = true;   // it comes from the server, so it can take a moment
      await downloadPrintFile(print, bannerId);
      btn.disabled = false;
    });
    cell.appendChild(btn);
  }
  if (!cell.childNodes.length) cell.appendChild(el("span", { class: "muted", text: "No link or file yet" }));
  return cell;
}

async function loadPrints() {
  let data;
  try {
    data = await api("/api/prints");
  } catch (error) {
    showBanner("printsBanner", error.message, "error");
    return;
  }
  const queued = printsView === "queued", toGive = printsView === "to_give", forSale = printsView === "for_sale";
  const tabs = { printsQueuedBtn: ["queued", "Queue"], printsToGiveBtn: ["to_give", "To hand out"], printsSaleBtn: ["for_sale", "For sale"], printsGivenBtn: ["given", "Handed out"] };
  for (const [id, [view, label]] of Object.entries(tabs)) {
    const btn = document.getElementById(id);
    btn.classList.toggle("active", printsView === view);
    btn.textContent = `${label} (${data[view].length})`;
  }
  document.getElementById("printsDateHead").textContent = queued ? "Promised" : toGive || forSale ? "Printed" : "Handed out";
  document.getElementById("printsNameHead").textContent = forSale ? "Printed for" : "Ninja";

  const all = data[printsView];
  const search = document.getElementById("printsSearch").value;
  const rows = all.filter((p) => matchesSearch([p.name, p.description, p.file_name, p.model_link, p.promised_date, p.printed_date, p.given_date, p.sold_to], search));
  const stale = data.to_give.filter((p) => p.can_sell).length;
  document.getElementById("printsCountLabel").textContent = queued && data.queued.length
    ? `Up next: ${data.queued[0].name} (${printTitle(data.queued[0])})`
    : toGive && stale ? `${stale} waited ${data.sale_days} days or more: ${isAdminNow() ? "you can put" : "an admin can put"} ${stale === 1 ? "it" : "them"} up for sale` : "";

  const empty = document.getElementById("printsEmpty");
  empty.style.display = rows.length ? "none" : "block";
  empty.textContent = all.length ? "No prints match this search."
    : queued ? "No prints waiting. Press \"+ Add a print\" when a Ninja picks one."
    : toGive ? "Nothing printed is waiting to be handed out."
    : forSale ? `Nothing is for sale. An admin can add one, or put a print up for sale once it has waited ${data.sale_days} days under To hand out.` : "Nothing has been handed out yet.";

  const tbody = document.querySelector("#printsTable tbody");
  tbody.innerHTML = "";
  rows.forEach((p) => {
    const tr = el("tr", { class: queued && p.position === 1 ? "print-next" : "" });
    tr.appendChild(el("td", { class: "print-pos", text: queued ? String(p.position) : "" }));
    const who = el("td", {}, [p.name ? ninjaLink(p.name, p.ninja_uid) : el("span", { class: "muted", text: "Made to sell" })]);
    if (queued && p.position === 1) who.appendChild(el("div", { class: "print-next-badge", text: "Up next" }));
    tr.appendChild(who);
    if (p.sold_to) who.append(el("div", { class: "muted", text: "sold to" }), ninjaLink(p.sold_to, p.sold_to_uid));
    const what = el("td", { class: "print-desc", text: p.description || "" });
    if (p.sale_price) what.appendChild(el("div", { class: "print-price", text: bucks(p.sale_price) }));
    if (p.can_sell) what.appendChild(el("div", { class: "print-stale", text: `Waited ${data.sale_days}+ days` }));
    tr.appendChild(what);
    tr.appendChild(el("td", {}, [printModelCell(p, "printsBanner")]));
    const when = el("td", { text: queued ? p.promised_date : toGive || forSale ? p.printed_date : p.given_date });
    if (printsView === "given") when.appendChild(el("div", { class: "muted", text: `printed ${p.printed_date}` }));
    if (forSale) when.appendChild(el("div", { class: "muted", text: `for sale since ${p.sale_date}` }));
    if (p.waiting_days && p.name) when.appendChild(el("div", { class: "muted", text: `waiting ${p.waiting_days} day${p.waiting_days === 1 ? "" : "s"}` }));
    if (!queued && p.name) when.appendChild(el("div", { class: "muted", text: `promised ${p.promised_date}` }));
    tr.appendChild(when);

    const actions = el("td", { class: "print-actions" });
    if (queued) {
      const done = el("button", { class: p.position === 1 ? "btn-primary" : "btn-secondary", type: "button", text: "✔ Printed" });
      done.addEventListener("click", () => openPrintedModal(p));
      actions.appendChild(done);
    } else if (toGive) {
      const give = el("button", { class: "btn-primary", type: "button", title: `Mark as handed out to ${p.name}`, text: "✓ Given" });
      give.addEventListener("click", () => givePrint(p, "printsBanner"));
      const back = el("button", { class: "btn-secondary", type: "button", title: "Put it back in the queue (marked printed by mistake)", text: "↩ Back to queue" });
      back.addEventListener("click", async () => {
        await api(`/api/prints/${p.id}/unprinted`, { method: "POST" });
        showBanner("printsBanner", `${printTitle(p)} for ${p.name} is back in the queue.`, "success");
        loadPrints();
      });
      actions.appendChild(give);
      if (p.can_sell) {
        const sale = el("button", { class: "btn-secondary admin-only", type: "button", title: "Nobody collected it: let another Ninja buy it with Ninja Bucks", text: "Put up for sale" });
        sale.addEventListener("click", () => openSaleModal(p));
        actions.appendChild(sale);
      }
      actions.appendChild(back);
    } else if (forSale) {
      const sell = el("button", { class: "btn-primary", type: "button", title: "A Ninja is buying it", text: "Sell" });
      sell.addEventListener("click", () => openSellModal(p));
      const price = el("button", { class: "btn-secondary admin-only", type: "button", title: "Lower (or raise) the price", text: "Change price" });
      price.addEventListener("click", () => openSaleModal(p));
      const off = el("button", { class: "btn-secondary admin-only", type: "button", title: `Back under To hand out for ${p.name}`, text: "↩ Take off sale" });
      off.addEventListener("click", async () => {
        try {
          await api(`/api/prints/${p.id}/unsale`, { method: "POST" });
          showBanner("printsBanner", `${printTitle(p)} is off sale and back under To hand out for ${p.name}.`, "success");
        } catch (error) {
          showBanner("printsBanner", error.message, "error");
        }
        loadPrints();
      });
      actions.append(sell, price);
      if (p.name) actions.appendChild(off); // one made to sell has no Ninja to go back to: delete it instead
    } else {
      const back = el("button", { class: "btn-secondary", type: "button", title: p.sold_to ? "Not sold after all: put it back up for sale" : "Not handed out after all: put it back under To hand out",
        text: p.sold_to ? "↩ Undo sale" : "↩ Not given yet" });
      back.addEventListener("click", async () => {
        await api(`/api/prints/${p.id}/ungiven`, { method: "POST" });
        showBanner("printsBanner", p.sold_to ? `${printTitle(p)} is back up for sale. Give ${p.sold_to} their ${bucks(p.sale_price)} back.`
          : `${printTitle(p)} for ${p.name} is back under To hand out. ` +
          "Anything already recorded under Rewards given stays there (undo it there if needed).", "success");
        loadPrints();
      });
      actions.appendChild(back);
    }
    const edit = el("button", { class: "btn-icon btn-edit", type: "button", title: "Edit", text: "✎" });
    edit.addEventListener("click", () => openPrintModal(p));
    const del = el("button", { class: "btn-icon", type: "button", title: "Delete", text: "✖" });
    del.addEventListener("click", async () => {
      const ok = await confirmDialog("Delete print", `Delete "${printTitle(p)}"${printFor(p)}${p.has_file ? " and its file" : ""}? This can't be undone.`);
      if (!ok) return;
      await api(`/api/prints/${p.id}`, { method: "DELETE" });
      loadPrints();
    });
    actions.append(edit, del);
    tr.appendChild(actions);
    tbody.appendChild(tr);
  });
}

function setPrintsView(view) {
  printsView = view;
  loadPrints();
}
document.getElementById("printsQueuedBtn").addEventListener("click", () => setPrintsView("queued"));
document.getElementById("printsToGiveBtn").addEventListener("click", () => setPrintsView("to_give"));
document.getElementById("printsSaleBtn").addEventListener("click", () => setPrintsView("for_sale"));
document.getElementById("printsGivenBtn").addEventListener("click", () => setPrintsView("given"));

// Handed out: asks first, and says whether it also counts as a 3D print given on Rewards owed.
async function givePrint(print, bannerId) {
  const owed = print.prints_owed > 0;
  const ok = await confirmDialog("Handed out", `Mark ${printTitle(print)} as handed out to ${print.name}? ` + (owed
    ? `This also adds 1 × 3D Print to Rewards given (${print.name} has ${print.prints_owed} owed, this makes it ${print.prints_owed - 1}).`
    : `${print.name} has no 3D prints owed on Rewards owed, so nothing is added to Rewards given.`));
  if (!ok) return;
  try {
    const result = await api(`/api/prints/${print.id}/given`, { method: "POST", body: JSON.stringify({ record_given: owed }) });
    showBanner(bannerId, `Handed out: ${printTitle(print)} for ${print.name}.` +
      (result.recorded_given ? " 1 × 3D Print recorded under Rewards given." : ""), "success");
  } catch (error) {
    showBanner(bannerId, error.message, "error");
    return;
  }
  if (rewardsPart === "prints") loadPrints();
  if (profileNinja && document.getElementById("ninjaProfileOverlay").classList.contains("open")) openNinjaProfile({ uid: profileNinja.uid });
}
document.getElementById("printsSearch").addEventListener("input", () => loadPrints());
document.getElementById("addPrintBtn").addEventListener("click", () => openPrintModal(null));
document.getElementById("addSalePrintBtn").addEventListener("click", () => openPrintModal(null, "", true));

// ---- Add / edit window

let printNinjas = [];
function updatePrintNinjaHint() {
  const typed = personKey(document.getElementById("pf_name").value);
  const n = printNinjas.find((x) => personKey(x.name) === typed);
  document.getElementById("pf_owed_hint").textContent = n
    ? `${n.prints_owed} 3D print${n.prints_owed === 1 ? "" : "s"} owed on Rewards owed · ${n.queued} in the queue now` : "";
}
document.getElementById("pf_name").addEventListener("input", updatePrintNinjaHint);

// The names to pick from (adding a print, or who is buying one).
async function fillPrintNinjas() {
  try {
    printNinjas = await api("/api/prints/ninjas");
    const list = document.getElementById("printNinjaOptions");
    list.innerHTML = "";
    printNinjas.forEach((n) => list.appendChild(el("option", { value: n.name,
      label: n.prints_owed ? `${n.prints_owed} print${n.prints_owed === 1 ? "" : "s"} owed` : "" })));
  } catch (_) { /* the names are only suggestions */ }
}

async function openPrintModal(print, ninjaName, forSale = false) {
  editingPrint = print;
  addingForSale = forSale;
  const noNinja = forSale || !!(print && !print.name);
  document.getElementById("pf_name_field").style.display = noNinja ? "none" : "";
  document.getElementById("pf_promised_field").style.display = noNinja ? "none" : "";
  document.getElementById("pf_price_field").style.display = forSale ? "" : "none";
  document.getElementById("pf_price").value = "";
  hideBanner("printFormError");
  document.getElementById("printModalTitle").textContent = print ? "Edit 3D print" : forSale ? "Add a 3D print for sale" : "Add a 3D print";
  document.getElementById("printModalSubmit").textContent = print ? "Save" : forSale ? "Put up for sale" : "Add to queue";
  document.getElementById("printModalSubmit").disabled = false;
  document.getElementById("pf_name").value = print ? print.name : ninjaName || "";
  document.getElementById("pf_description").value = print ? print.description || "" : "";
  document.getElementById("pf_link").value = print ? print.model_link || "" : "";
  document.getElementById("pf_file").value = "";
  document.getElementById("pf_promised").value = print ? print.promised_date : todayInput();
  document.getElementById("pf_printed_field").style.display = forSale || (print && print.printed_date) ? "" : "none";
  document.getElementById("pf_printed").value = forSale ? todayInput() : print && print.printed_date ? print.printed_date : "";
  document.getElementById("pf_given_field").style.display = print && print.given_date ? "" : "none";
  document.getElementById("pf_given").value = print && print.given_date ? print.given_date : "";

  const current = document.getElementById("pf_current_file");
  current.innerHTML = "";
  if (print && print.has_file) {
    const remove = el("input", { type: "checkbox", id: "pf_remove_file" });
    current.append(
      el("span", { text: `Saved: ${print.file_name} (${printSizeText(print.file_size || 0)}). Choose another file to replace it, or ` }),
      el("label", {}, [remove, document.createTextNode(" remove it")]));
  }

  document.getElementById("printModalOverlay").classList.add("open");
  await fillPrintNinjas();
  updatePrintNinjaHint();
  document.getElementById(print || ninjaName || forSale ? "pf_description" : "pf_name").focus();
}

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.readAsDataURL(file);
  });
}

function closePrintModal() {
  document.getElementById("printModalOverlay").classList.remove("open");
}
document.getElementById("printModalCancel").addEventListener("click", closePrintModal);

document.getElementById("printModalSubmit").addEventListener("click", async () => {
  const btn = document.getElementById("printModalSubmit");
  const body = {
    name: document.getElementById("pf_name").value.trim(),
    description: document.getElementById("pf_description").value.trim(),
    model_link: document.getElementById("pf_link").value.trim(),
    promised_date: document.getElementById("pf_promised").value,
  };
  if (addingForSale) body.price = document.getElementById("pf_price").value;
  if (addingForSale || (editingPrint && editingPrint.printed_date)) body.printed_date = document.getElementById("pf_printed").value;
  if (editingPrint && editingPrint.given_date) body.given_date = document.getElementById("pf_given").value;
  const remove = document.getElementById("pf_remove_file");
  if (remove && remove.checked) body.remove_file = true;
  const file = document.getElementById("pf_file").files[0];
  if (file && file.size > PRINT_FILE_LIMIT) {
    showBanner("printFormError", `That file is ${printSizeText(file.size)}. Files up to 2 MB can be kept here; ` +
      "for a bigger one, put it in Google Drive (or Tinkercad / Thingiverse) and paste the link instead.", "error");
    return;
  }
  btn.disabled = true;
  try {
    if (file) body.file = { name: file.name, type: file.type, data: await readFileBase64(file) };
    if (editingPrint) await api(`/api/prints/${editingPrint.id}`, { method: "PUT", body: JSON.stringify(body) });
    else if (addingForSale) {
      const { price } = await api("/api/prints/for-sale", { method: "POST", body: JSON.stringify(body) });
      showBanner("printsBanner", `${body.description || (file && file.name) || "3D print"} is for sale for ${bucks(price)}.`, "success");
      printsView = "for_sale";
    } else await api("/api/prints", { method: "POST", body: JSON.stringify(body) });
    closePrintModal();
    if (rewardsPart === "prints") loadPrints();
    if (profileNinja && document.getElementById("ninjaProfileOverlay").classList.contains("open")) openNinjaProfile({ uid: profileNinja.uid });
  } catch (error) {
    showBanner("printFormError", error.message, "error");
    btn.disabled = false;
  }
});

// ---- Mark as printed window. Recording it as a given reward is a separate, visible choice.

function openPrintedModal(print) {
  printedFor = print;
  hideBanner("printedError");
  document.getElementById("printedIntro").textContent = `${printTitle(print)} for ${print.name} (promised ${print.promised_date}).` +
    (print.position > 1 ? ` It is #${print.position} in the queue; marking it printed is fine, the others keep their order.` : "");
  document.getElementById("pd_date").value = todayInput();
  document.getElementById("printedSubmit").disabled = false;
  document.getElementById("printedModalOverlay").classList.add("open");
}

document.getElementById("printedCancel").addEventListener("click", () => {
  document.getElementById("printedModalOverlay").classList.remove("open");
});

document.getElementById("printedSubmit").addEventListener("click", async () => {
  const btn = document.getElementById("printedSubmit");
  btn.disabled = true;
  try {
    await api(`/api/prints/${printedFor.id}/printed`, { method: "POST", body: JSON.stringify({
      printed_date: document.getElementById("pd_date").value,
    }) });
    document.getElementById("printedModalOverlay").classList.remove("open");
    showBanner("printsBanner", `Marked printed: ${printTitle(printedFor)} for ${printedFor.name}. It's now under To hand out.`, "success");
    if (rewardsPart === "prints") loadPrints();
    if (profileNinja && document.getElementById("ninjaProfileOverlay").classList.contains("open")) openNinjaProfile({ uid: profileNinja.uid });
  } catch (error) {
    showBanner("printedError", error.message, "error");
    btn.disabled = false;
  }
});

// ---- For sale: an admin sets the price of a print nobody collected; anyone can sell it to another Ninja.

function openSaleModal(print) {
  saleFor = print;
  hideBanner("saleError");
  const changing = !!print.sale_price;
  document.getElementById("saleModalTitle").textContent = changing ? "Change price" : "Put up for sale";
  document.getElementById("saleSubmit").textContent = changing ? "Save price" : "Put up for sale";
  document.getElementById("saleIntro").textContent = `${printTitle(print)}, printed${printFor(print)} on ${print.printed_date}` +
    (changing ? `. For sale since ${print.sale_date}, ${bucks(print.sale_price)} now. Nobody buying it? Try a lower price.` : ` (waiting ${print.waiting_days} days).`) + (changing ? "" : ` Any other Ninja can then buy it. ${print.name} keeps any 3D print they are owed.`);
  document.getElementById("sale_price").value = print.sale_price || "";
  document.getElementById("saleSubmit").disabled = false;
  document.getElementById("saleModalOverlay").classList.add("open");
  document.getElementById("sale_price").focus();
}

document.getElementById("saleCancel").addEventListener("click", () => document.getElementById("saleModalOverlay").classList.remove("open"));

document.getElementById("saleSubmit").addEventListener("click", async () => {
  const btn = document.getElementById("saleSubmit");
  btn.disabled = true;
  try {
    const { price } = await api(`/api/prints/${saleFor.id}/sale`, { method: "POST", body: JSON.stringify({ price: document.getElementById("sale_price").value }) });
    document.getElementById("saleModalOverlay").classList.remove("open");
    showBanner("printsBanner", `${printTitle(saleFor)} is for sale for ${bucks(price)}.`, "success");
    loadPrints();
  } catch (error) {
    showBanner("saleError", error.message, "error");
    btn.disabled = false;
  }
});

function openSellModal(print) {
  sellFor = print;
  hideBanner("sellError");
  document.getElementById("sellIntro").textContent = `${printTitle(print)}, ${bucks(print.sale_price)}.`;
  document.getElementById("sellHint").textContent = `Collect ${bucks(print.sale_price)} from the buyer. Nobody's Rewards owed changes.`;
  document.getElementById("sell_name").value = "";
  document.getElementById("sell_date").value = todayInput();
  document.getElementById("sellSubmit").disabled = false;
  document.getElementById("sellModalOverlay").classList.add("open");
  document.getElementById("sell_name").focus();
  fillPrintNinjas();
}

document.getElementById("sellCancel").addEventListener("click", () => document.getElementById("sellModalOverlay").classList.remove("open"));

document.getElementById("sellSubmit").addEventListener("click", async () => {
  const btn = document.getElementById("sellSubmit");
  const name = document.getElementById("sell_name").value.trim();
  btn.disabled = true;
  try {
    const { price } = await api(`/api/prints/${sellFor.id}/sold`, { method: "POST", body: JSON.stringify({ name, sold_date: document.getElementById("sell_date").value }) });
    document.getElementById("sellModalOverlay").classList.remove("open");
    showBanner("printsBanner", `Sold: ${printTitle(sellFor)} to ${name} for ${bucks(price)}. It's now under Handed out.`, "success");
    loadPrints();
  } catch (error) {
    showBanner("sellError", error.message, "error");
    btn.disabled = false;
  }
});

// ================================================================
// DRIVE FOLDERS: shared Google Drive links for staff (js/api/drive.js)
// ================================================================

const DRIVE_SUGGESTIONS = ["Gold belt submissions", "Sensei game submissions", "Ninja project showcase", "Staff training"];
let driveFolders = [];
let driveEditing = -1; // index being edited, -1 = adding a new one

async function loadDriveFolders() {
  const box = document.getElementById("driveFolders");
  if (!box) return; // an old saved copy of the page without this tab
  try {
    driveFolders = await api("/api/drive-folders");
  } catch (error) {
    showBanner("driveBanner", error.message, "error");
    return;
  }
  renderDriveFolders();
}

function renderDriveFolders() {
  const box = document.getElementById("driveFolders");
  box.innerHTML = "";
  if (!driveFolders.length) {
    box.appendChild(el("div", { class: "empty-state", text: isAdminNow() ? "No folders yet. Add the first one below." : "No folders yet. An admin can add them." }));
  }
  driveFolders.forEach((f, i) => {
    const open = el("a", { class: "btn-primary btn-small", href: f.url, target: "_blank", rel: "noopener noreferrer", text: "Open ↗" });
    const edit = el("button", { class: "btn-icon btn-edit admin-only", type: "button", title: "Edit this folder", text: "✎" });
    edit.addEventListener("click", () => startDriveEdit(i));
    const remove = el("button", { class: "btn-icon admin-only", type: "button", title: "Remove from this list (the folder in Drive is not touched)", text: "✕" });
    remove.addEventListener("click", async () => {
      if (!(await confirmDialog("Remove Folder", `Remove "${f.name}" from this list?\n\nThe folder itself stays in Google Drive.`))) return;
      await saveDriveFolders(driveFolders.filter((_, j) => j !== i), `Removed "${f.name}".`);
    });
    const card = el("div", { class: "drive-card" }, [
      el("div", { class: "drive-card-head" }, [
        el("span", { class: "drive-icon", text: "📁" }),
        el("span", { class: "drive-name", text: f.name }),
        el("span", { class: "drive-tools" }, [edit, remove]),
      ]),
    ]);
    if (f.note) card.appendChild(el("div", { class: "drive-note", text: f.note }));
    card.appendChild(el("div", { class: "drive-card-foot" }, [open]));
    box.appendChild(card);
  });

  // Quick names for the usual folders not added yet
  const sugg = document.getElementById("driveSuggestions");
  sugg.innerHTML = "";
  const have = new Set(driveFolders.map((f) => f.name.toLowerCase()));
  const missing = DRIVE_SUGGESTIONS.filter((s) => !have.has(s.toLowerCase()));
  if (driveEditing < 0 && missing.length) {
    sugg.appendChild(el("span", { class: "muted", text: "Quick add:" }));
    missing.forEach((name) => {
      const chip = el("button", { class: "drive-chip", type: "button", text: "+ " + name });
      chip.addEventListener("click", () => {
        document.getElementById("driveName").value = name;
        document.getElementById("driveUrl").focus();
      });
      sugg.appendChild(chip);
    });
  }
}

function startDriveEdit(i) {
  driveEditing = i;
  const f = driveFolders[i];
  document.getElementById("driveName").value = f.name;
  document.getElementById("driveUrl").value = f.url;
  document.getElementById("driveNote").value = f.note || "";
  document.getElementById("driveFormTitle").textContent = `Edit "${f.name}"`;
  document.getElementById("driveSaveBtn").textContent = "Save changes";
  document.getElementById("driveCancelBtn").style.display = "";
  hideBanner("driveFormBanner");
  renderDriveFolders();
  document.getElementById("driveName").scrollIntoView({ behavior: "smooth", block: "center" });
}

function resetDriveForm() {
  driveEditing = -1;
  ["driveName", "driveUrl", "driveNote"].forEach((id) => { document.getElementById(id).value = ""; });
  document.getElementById("driveFormTitle").textContent = "Add a folder";
  document.getElementById("driveSaveBtn").textContent = "Add folder";
  document.getElementById("driveCancelBtn").style.display = "none";
}

async function saveDriveFolders(list, message) {
  hideBanner("driveBanner");
  try {
    driveFolders = await api("/api/drive-folders", { method: "PUT", body: JSON.stringify({ folders: list }) });
    resetDriveForm();
    renderDriveFolders();
    showBanner("driveBanner", message, "success");
    return true;
  } catch (error) {
    showBanner("driveFormBanner", error.message, "error");
    return false;
  }
}

if (document.getElementById("driveSaveBtn")) {
  document.getElementById("driveSaveBtn").addEventListener("click", () => {
    hideBanner("driveFormBanner");
    const folder = {
      name: document.getElementById("driveName").value.trim(),
      url: document.getElementById("driveUrl").value.trim(),
      note: document.getElementById("driveNote").value.trim(),
    };
    const list = [...driveFolders];
    if (driveEditing >= 0) list[driveEditing] = folder; else list.push(folder);
    saveDriveFolders(list, driveEditing >= 0 ? `Saved "${folder.name}".` : `Added "${folder.name}".`);
  });
  document.getElementById("driveCancelBtn").addEventListener("click", () => { hideBanner("driveFormBanner"); resetDriveForm(); renderDriveFolders(); });
}

// ================================================================
// SETTINGS
// ================================================================

function renderSettingsForm() {
  const container = document.getElementById("settingsFields");
  container.innerHTML = "";

  Object.keys(SETTINGS_LABELS).forEach((key) => {
    const wrap = el("div", { class: "settings-field" });
    wrap.appendChild(el("label", { text: SETTINGS_LABELS[key] }));
    const textarea = el("textarea", { id: "settings_" + key });
    textarea.value = (settings[key] || []).join("\n");
    textarea.readOnly = !isAdminNow();   // only admins change the lists (checked again by the shared database)
    wrap.appendChild(textarea);
    container.appendChild(wrap);
  });
  document.getElementById("saleDaysSetting").value = (settings.print_sale_days || [])[0] || "30"; // DEFAULT_SALE_DAYS in js/lib/print_queue.js
}

document.getElementById("saveSettingsBtn").addEventListener("click", async () => {
  hideBanner("settingsBanner");

  try {
    // First, because it is the one that can be refused (not a number): then nothing is half saved.
    const saleDays = [document.getElementById("saleDaysSetting").value.trim()];
    await api("/api/settings/print_sale_days", { method: "PUT", body: JSON.stringify({ values: saleDays }) });
    settings.print_sale_days = saleDays;
    for (const key of Object.keys(SETTINGS_LABELS)) {
      const values = document.getElementById("settings_" + key).value
        .split("\n")
        .map((v) => v.trim())
        .filter(Boolean);
      await api("/api/settings/" + key, { method: "PUT", body: JSON.stringify({ values }) });
      settings[key] = values;
    }
    showBanner("settingsBanner", "Settings saved.", "success");
  } catch (error) {
    showBanner("settingsBanner", error.message, "error");
  }
});

// ---- Message templates (Settings): the "Start from" list in the Email parents window ----

let templatesDraft = null;   // the list being edited
let templatesDirty = false;  // unsaved changes: a teammate's update doesn't wipe them

function renderTemplateEditor(force) {
  if (templatesDirty && !force) return;
  const admin = isAdminNow();
  templatesDraft = emailTemplates().filter((t) => t.id !== "blank").map((t) => ({ ...t }));
  templatesDirty = false;
  document.getElementById("missedTextSetting").value = emailMissedText();
  document.getElementById("missedTextSetting").readOnly = !admin;
  drawTemplateList();
}

function drawTemplateList(openIndex) {
  const admin = isAdminNow();
  const box = document.getElementById("templateList");
  box.innerHTML = "";
  templatesDraft.forEach((t, i) => {
    const card = el("details", { class: "template-card" });
    if (i === openIndex) card.open = true;
    const summary = el("summary", {}, [el("b", { text: t.label || "New template" })]);
    if (t.subject) summary.appendChild(el("span", { class: "muted", text: " \u2014 " + t.subject }));
    if (t.id === "missed") summary.appendChild(el("span", { class: "template-tag", text: "used for Missed" }));
    if (t.id === "camp") summary.appendChild(el("span", { class: "template-tag", text: "used for Tinkercad camps" }));
    if (t.id === "camp-files") summary.appendChild(el("span", { class: "template-tag", text: "used for other camps" }));
    card.appendChild(summary);
    const field = (labelText, node) => el("label", { class: "template-field" }, [el("span", { text: labelText }), node]);
    const name = el("input", { type: "text", value: t.label });
    const subject = el("input", { type: "text", value: t.subject });
    const body = el("textarea", { class: "template-body" });
    body.value = t.body;
    [name, subject, body].forEach((input) => {
      input.readOnly = !admin;
      input.addEventListener("input", () => {
        t.label = name.value; t.subject = subject.value; t.body = body.value;
        templatesDirty = true;
        summary.firstChild.textContent = t.label || "New template";
      });
    });
    card.appendChild(field("Name (shown under Start from)", name));
    card.appendChild(field("Subject", subject));
    card.appendChild(field("Message", body));
    const actions = el("div", { class: "template-actions admin-only" });
    const move = (to) => {
      const [item] = templatesDraft.splice(i, 1);
      templatesDraft.splice(to, 0, item);
      templatesDirty = true;
      drawTemplateList(to);
    };
    const up = el("button", { class: "btn-secondary btn-small", type: "button", text: "\u2191 Move up" });
    up.disabled = i === 0;
    up.addEventListener("click", () => move(i - 1));
    const down = el("button", { class: "btn-secondary btn-small", type: "button", text: "\u2193 Move down" });
    down.disabled = i === templatesDraft.length - 1;
    down.addEventListener("click", () => move(i + 1));
    actions.appendChild(up);
    actions.appendChild(down);
    if (t.id === "camp-files") {
      actions.appendChild(el("span", { class: "muted", text: "The Camps page starts the emails of camps without Tinkercad from this one, so it can be changed but not deleted. It can also use {camp}." }));
    } else if (t.id === "camp") {
      actions.appendChild(el("span", { class: "muted", text: "The Camps page starts the emails of Tinkercad camps from this one, so it can be changed but not deleted. It can also use {camp}, {class code} and {nickname}." }));
    } else if (t.id !== "missed") {
      const del = el("button", { class: "btn-danger btn-small", type: "button", text: "Delete template" });
      del.addEventListener("click", async () => {
        if (!(await confirmDialog("Delete template?", `Delete the "${t.label || "new"}" template? It is gone for everyone once you press Save templates.`))) return;
        templatesDraft.splice(i, 1);
        templatesDirty = true;
        drawTemplateList();
      });
      actions.appendChild(del);
    } else {
      actions.appendChild(el("span", { class: "muted", text: "The Missed button uses this one for its email, so it can be changed but not deleted." }));
    }
    card.appendChild(actions);
    box.appendChild(card);
  });
}

document.getElementById("addTemplateBtn").addEventListener("click", () => {
  templatesDraft.push({ id: "", label: "", subject: "", body: "Hi {parent},\n\n\n\nThank you!\n" });
  templatesDirty = true;
  drawTemplateList(templatesDraft.length - 1);
});
document.getElementById("missedTextSetting").addEventListener("input", () => { templatesDirty = true; });

document.getElementById("saveTemplatesBtn").addEventListener("click", async () => {
  hideBanner("templatesBanner");
  try {
    messageTemplates = await api("/api/message-templates", {
      method: "PUT",
      body: JSON.stringify({ templates: templatesDraft, missed_text: document.getElementById("missedTextSetting").value }),
    });
    emailMissed.text = "";
    renderTemplateEditor(true);
    showBanner("templatesBanner", "Templates saved. Everyone sees them under Start from in the Email parents window.", "success");
  } catch (error) {
    showBanner("templatesBanner", error.message, "error");
  }
});

// ================================================================
// CAMPS (admins only): sign-ups from the camp schedule file, Tinkercad class codes and nicknames,
// and one email per family. Reading / comparing the file and the email text: js/lib/camps.js
// ================================================================

let campGroups = [];       // GET /api/camps
let campsWeek = null;      // start date picked, "" = all weeks, null = not picked yet
let campReview = null;     // what the import window is showing
let campMail = null;       // { group, opened: Set, blanks: {}, template }
let campsView = "signups"; // "signups" | "materials"
let campMaterials = [];    // GET /api/camps/materials: [{ camp, scheduled, materials }]
let editingMaterial = null; // the material in the add/edit window (null = adding)
const campMaterialsOpen = new Set(); // camps (by key) whose materials are unfolded on Sign-ups

const campTitle = (g) => `${window.ninjaCamps.campDatesLabel(g.start_date, g.end_date)}${g.time_slot ? " \u00b7 " + g.time_slot : ""}`;

async function loadCamps() {
  if (!isAdminNow()) return;
  try {
    [campGroups, campMaterials] = await Promise.all([api("/api/camps"), api("/api/camps/materials")]);
  } catch (error) {
    showBanner("campsBanner", error.message, "error");
    return;
  }
  renderCamps();
}

function renderCampWeeks() {
  const weeks = new Map(campGroups.map((g) => [g.start_date, g]));
  const starts = [...weeks.keys()];   // already in date order
  // Opens on the camp week that is on now or comes next, else the latest one.
  if (campsWeek === null || (campsWeek !== "" && !weeks.has(campsWeek))) {
    const now = new Date();
    const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
    campsWeek = starts.length ? starts.find((s) => (weeks.get(s).end_date || s) >= today) ?? starts[starts.length - 1] : null;
  }
  const select = document.getElementById("campsWeek");
  select.innerHTML = "";
  select.appendChild(el("option", { value: "all", text: "All weeks" }));
  starts.forEach((s) => select.appendChild(el("option", { value: "w" + s, text: window.ninjaCamps.campDatesLabel(s, weeks.get(s).end_date) })));
  select.value = campsWeek ? "w" + campsWeek : "all";
  select.style.display = starts.length ? "" : "none";
}

function campsShown() {
  const search = document.getElementById("campsSearch").value.trim().toLowerCase();
  const number = /[a-z@]/.test(search) ? "" : search.replace(/\D/g, "");
  const hit = (k) => [k.name, k.parent_name, k.email, k.nickname, k.phone].some((v) => String(v || "").toLowerCase().includes(search)) ||
    (number.length >= 3 && String(k.phone || "").replace(/\D/g, "").includes(number));
  return campGroups.filter((g) => !campsWeek || g.start_date === campsWeek)
    .filter((g) => !search || g.camp.toLowerCase().includes(search) || g.kids.some(hit));
}

// A text box that saves when you leave it (or press Enter).
function campInput(value, attrs, save) {
  const input = el("input", { type: "text", autocomplete: "off", spellcheck: "false", maxlength: "60", ...attrs, value: value || "" });
  let saved = value || "";
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); });
  input.addEventListener("change", async () => {
    const next = input.value.trim(), before = saved;
    input.value = next;
    if (next === before) return;
    saved = next;
    try {
      await save(next);
      input.setAttribute("value", next);
      hideBanner("campsBanner");
    } catch (error) {
      saved = before;
      showBanner("campsBanner", "Not saved: " + error.message, "error");
    }
  });
  return input;
}

async function removeCampSignups(uids, title, message) {
  if (!(await confirmDialog(title, message))) return;
  try {
    await api("/api/camps/remove", { method: "POST", body: JSON.stringify({ uids }) });
    showBanner("campsBanner", `${plural(uids.length, "sign-up")} removed.`, "success");
  } catch (error) {
    showBanner("campsBanner", error.message, "error");
  }
  loadCamps();
}

function campCard(g) {
  const code = campInput(g.class_code, { placeholder: "e.g. ABC-DEF-GHI", "aria-label": `Tinkercad class code for ${g.camp}` }, async (value) => {
    const before = g.class_code;
    g.class_code = value;             // straight away, so the email window opened next has it
    try {
      await api("/api/camps/class-code", { method: "PUT", body: JSON.stringify({ uids: g.kids.map((k) => k.uid), class_code: value }) });
    } catch (error) { g.class_code = before; throw error; }
  });
  const email = el("button", { class: "btn-primary", type: "button", text: "\u2709 Email all parents" });
  email.addEventListener("click", () => openCampEmail(g));
  const roster = el("button", { class: "btn-secondary", type: "button", title: "A page to print: ages, parents, phones, comments and a box to tick for each day", text: "\ud83d\udda8 Roster" });
  roster.addEventListener("click", () => printCampRosters([g], roster));
  const remove = el("button", { class: "btn-icon", type: "button", title: "Remove this camp", "aria-label": `Remove ${g.camp}`, text: "\u2716" });
  remove.addEventListener("click", () => removeCampSignups(g.kids.map((k) => k.uid), "Remove this camp?",
    `Remove ${g.camp} (${campTitle(g)}) and its ${plural(g.kids.length, "sign-up")}, with their nicknames and class code?\n\nIts materials are kept, and children on the Ninjas page are not touched.`));

  const uses = el("input", { type: "checkbox" });
  uses.checked = g.tinkercad;
  uses.addEventListener("change", async () => {
    uses.disabled = true;
    try {
      await api("/api/camps/tinkercad", { method: "PUT", body: JSON.stringify({ camp: g.camp, uses: uses.checked }) });
      hideBanner("campsBanner");
    } catch (error) { showBanner("campsBanner", "Not saved: " + error.message, "error"); }
    loadCamps();
  });

  const body = el("tbody");
  g.kids.forEach((k) => {
    const nickname = g.tinkercad && campInput(k.nickname, { placeholder: "nickname", "aria-label": `Tinkercad nickname for ${k.name}` }, async (value) => {
      const before = k.nickname;
      k.nickname = value;
      try {
        await api("/api/camps/nickname", { method: "PUT", body: JSON.stringify({ uid: k.uid, nickname: value }) });
      } catch (error) { k.nickname = before; throw error; }
    });
    const del = el("button", { class: "btn-icon", type: "button", title: "Remove from this camp", "aria-label": `Remove ${k.name}`, text: "\u2716" });
    del.addEventListener("click", () => removeCampSignups([k.uid], "Remove from this camp?", `Remove ${k.name} from ${g.camp} (${campTitle(g)})?`));
    const name = el("td", {}, [el("b", { text: k.name })]);
    if (k.comments) name.appendChild(el("div", { class: "muted camp-comment", text: k.comments }));
    body.appendChild(el("tr", {}, [name, el("td", { text: k.age || "" }), el("td", { text: k.parent_name || "" }),
      k.email ? el("td", { text: k.email }) : el("td", { class: "email-warning", text: "no email" }), el("td", { text: k.phone || "" }),
      ...(nickname ? [el("td", {}, [nickname])] : []), el("td", { class: "muted", text: linkSentText(k.email_sent) || "not yet" }), el("td", {}, [del])]));
  });
  const head = el("tr", {}, ["Child", "Age", "Parent", "Email", "Phone", ...(g.tinkercad ? ["Tinkercad nickname"] : []), "Last emailed", ""].map((t) => el("th", { text: t })));
  return el("div", { class: "camp-card" }, [
    el("div", { class: "camp-head" }, [
      el("div", { class: "camp-title" }, [el("b", { text: g.camp }), el("div", { class: "muted", text: `${campTitle(g)} \u00b7 ${plural(g.kids.length, "child", "children")}` }),
        el("label", { class: "camp-uses", title: "For every week of this camp. Untick it to hide the class code and nicknames (anything typed in is kept)." }, [uses, el("span", { text: "Uses Tinkercad" })])]),
      ...(g.tinkercad ? [el("label", { class: "camp-code" }, [el("span", { text: "Tinkercad class code" }), code])] : []), roster, email, remove]),
    el("div", { class: "camp-table" }, [el("table", {}, [el("thead", {}, [head]), body])]),
    campCardMaterials(g),
  ]);
}

async function printCampRosters(groups, button) {
  button.disabled = true;
  hideBanner("campsBanner");
  try {
    openDownload(await api("/api/camps/roster", { method: "POST", body: JSON.stringify({ keys: groups.map((g) => g.key) }) }));
  } catch (error) {
    showBanner("campsBanner", error.message, "error");
  }
  button.disabled = false;
}

function renderCamps() {
  const materials = campsView === "materials";
  document.getElementById("campsSignupsBtn").classList.toggle("active", !materials);
  document.getElementById("campsMaterialsBtn").classList.toggle("active", materials);
  document.querySelectorAll("#tab-camps .camps-signups-only").forEach((n) => { n.style.display = materials ? "none" : ""; });
  document.getElementById("addMaterialBtn").style.display = materials ? "" : "none";
  document.getElementById("campsSearch").placeholder = materials ? "Search camp, title, file or notes\u2026" : "Search camp, child, parent, email or phone\u2026";
  if (materials) { renderCampMaterials(); return; }
  renderCampWeeks();
  const shown = campsShown();
  const list = document.getElementById("campsList");
  list.innerHTML = "";
  shown.forEach((g) => list.appendChild(campCard(g)));
  const empty = document.getElementById("campsEmpty");
  empty.style.display = shown.length ? "none" : "block";
  empty.textContent = campGroups.length ? "No camps match." : "No camps yet. Press Import camp schedule and pick the Excel file.";
  document.getElementById("deleteCampsBtn").disabled = !shown.length;
  document.getElementById("printRostersBtn").disabled = !shown.length;
}

function showCampsView(view) {
  campsView = view;
  document.getElementById("campsSearch").value = "";
  hideBanner("campsBanner");
  renderCamps();
}
document.getElementById("campsSignupsBtn").addEventListener("click", () => showCampsView("signups"));
document.getElementById("campsMaterialsBtn").addEventListener("click", () => showCampsView("materials"));
document.getElementById("printRostersBtn").addEventListener("click", (e) => printCampRosters(campsShown(), e.currentTarget));

// ---- Materials: files, links and notes kept with a camp's name (js/lib/camp_materials.js)

const materialDay = (day) => (day ? `Day ${day}` : "Whole camp");

function materialRow(m) {
  const links = el("div", { class: "material-links" });
  if (m.file_size) {
    const get = el("button", { class: "link-btn", type: "button", title: "Save the file", text: `\u2b07 ${m.file_name} (${printSizeText(m.file_size)})` });
    get.addEventListener("click", async () => {
      get.disabled = true;   // it comes from the server, so it can take a moment
      try {
        saveBase64File(await api(`/api/camps/materials/${encodeURIComponent(m.uid)}/file`), "material");
      } catch (error) { showBanner("campsBanner", error.message, "error"); }
      get.disabled = false;
    });
    links.appendChild(get);
  }
  if (m.link) {
    let host = m.link;
    try { host = new URL(m.link).hostname.replace(/^www\./, ""); } catch (_) { /* shown as is */ }
    links.appendChild(el("a", { href: m.link, target: "_blank", rel: "noopener noreferrer", title: m.link, text: `\ud83d\udd17 ${host}` }));
  }
  const main = el("div", { class: "material-main" }, [el("b", { text: m.name })]);
  if (links.childNodes.length) main.appendChild(links);
  if (m.notes) main.appendChild(el("div", { class: "material-notes", text: m.notes }));
  const edit = el("button", { class: "btn-icon btn-edit", type: "button", title: "Edit", "aria-label": `Edit ${m.name}`, text: "\u270e" });
  edit.addEventListener("click", () => openMaterial(m));
  const del = el("button", { class: "btn-icon", type: "button", title: "Delete", "aria-label": `Delete ${m.name}`, text: "\u2716" });
  del.addEventListener("click", async () => {
    if (!(await confirmDialog("Delete material?", `Delete "${m.name}" from ${m.camp}${m.file_size ? ", with its file" : ""}? It goes from every week of this camp.`))) return;
    try {
      await api(`/api/camps/materials/${encodeURIComponent(m.uid)}`, { method: "DELETE" });
      showBanner("campsBanner", `"${m.name}" deleted.`, "success");
    } catch (error) { showBanner("campsBanner", error.message, "error"); }
    loadCamps();
  });
  return el("div", { class: "material-row" }, [el("div", { class: "material-day", text: materialDay(m.day) }), main, edit, del]);
}

function addMaterialButton(camp) {
  const add = el("button", { class: "btn-secondary btn-small", type: "button", text: "+ Add material" });
  add.addEventListener("click", () => openMaterial(null, camp));
  return add;
}

// The fold-out list at the bottom of a camp on Sign-ups.
function campCardMaterials(g) {
  const found = campMaterials.find((c) => c.materials.length && window.ninjaCamps.sameCamp(c.camp, g.camp));
  const materials = found ? found.materials : [];
  const box = el("details", { class: "camp-materials" }, [el("summary", { text: `Camp materials (${materials.length})` }), ...materials.map(materialRow), addMaterialButton(g.camp)]);
  box.open = campMaterialsOpen.has(g.key);
  box.addEventListener("toggle", () => { if (box.open) campMaterialsOpen.add(g.key); else campMaterialsOpen.delete(g.key); });
  return box;
}

function renderCampMaterials() {
  document.getElementById("campsWeek").style.display = "none";
  const search = document.getElementById("campsSearch").value;
  const shown = campMaterials.map((c) => ({ ...c, materials: matchesSearch([c.camp], search) ? c.materials
    : c.materials.filter((m) => matchesSearch([m.name, m.file_name, m.link, m.notes], search)) }))
    .filter((c) => c.materials.length || matchesSearch([c.camp], search));
  const list = document.getElementById("campsList");
  list.innerHTML = "";
  shown.forEach((c) => {
    const note = plural(c.materials.length, "material") + (c.scheduled ? "" : " \u00b7 no sign-ups under this camp name");
    const rows = c.materials.length ? c.materials.map(materialRow) : [el("div", { class: "muted material-empty", text: "Nothing yet." })];
    list.appendChild(el("div", { class: "camp-card" }, [
      el("div", { class: "camp-head" }, [el("div", { class: "camp-title" }, [el("b", { text: c.camp }), el("div", { class: "muted", text: note })]), addMaterialButton(c.camp)]), ...rows]));
  });
  const empty = document.getElementById("campsEmpty");
  empty.style.display = shown.length ? "none" : "block";
  empty.textContent = campMaterials.length ? "No materials match." : "No materials yet. Press + Add material to keep a camp's lesson plans, handouts and links here.";
}

function openMaterial(material, camp = "") {
  editingMaterial = material;
  hideBanner("materialError");
  document.getElementById("materialTitle").textContent = material ? "Edit camp material" : "Add camp material";
  const options = document.getElementById("cm_camp_options");
  options.innerHTML = "";
  campMaterials.forEach((c) => options.appendChild(el("option", { value: c.camp })));
  const days = document.getElementById("cm_day");
  days.innerHTML = "";
  for (let n = 0; n <= window.ninjaCamps.MAX_DAYS; n++) days.appendChild(el("option", { value: n ? String(n) : "", text: materialDay(n) }));
  document.getElementById("cm_camp").value = material ? material.camp : camp;
  document.getElementById("cm_name").value = material ? material.name : "";
  days.value = (material && material.day) || "";
  document.getElementById("cm_link").value = (material && material.link) || "";
  document.getElementById("cm_notes").value = (material && material.notes) || "";
  document.getElementById("cm_file").value = "";
  const current = document.getElementById("cm_current_file");
  current.innerHTML = "";
  if (material && material.file_size) {
    current.append(el("span", { text: `Saved: ${material.file_name} (${printSizeText(material.file_size)}). Choose another file to replace it, or ` }),
      el("label", {}, [el("input", { type: "checkbox", id: "cm_remove_file" }), document.createTextNode(" remove it")]));
  }
  document.getElementById("materialSubmit").disabled = false;
  document.getElementById("materialOverlay").classList.add("open");
  document.getElementById(material || camp ? "cm_name" : "cm_camp").focus();
}

document.getElementById("addMaterialBtn").addEventListener("click", () => openMaterial(null));
document.getElementById("materialCancel").addEventListener("click", () => document.getElementById("materialOverlay").classList.remove("open"));
document.getElementById("materialSubmit").addEventListener("click", async () => {
  const button = document.getElementById("materialSubmit");
  const value = (id) => document.getElementById(id).value;
  const body = { camp: value("cm_camp"), name: value("cm_name"), day: value("cm_day"), link: value("cm_link"), notes: value("cm_notes") };
  const remove = document.getElementById("cm_remove_file"), file = document.getElementById("cm_file").files[0];
  if (remove && remove.checked) body.remove_file = true;
  if (file && file.size > window.ninjaCamps.MAX_MATERIAL_BYTES) {
    showBanner("materialError", window.ninjaCamps.tooBigText(file.size), "error");
    return;
  }
  button.disabled = true;
  try {
    if (file) body.file = { name: file.name, type: file.type, data: await readFileBase64(file) };
    const saved = await api(editingMaterial ? `/api/camps/materials/${encodeURIComponent(editingMaterial.uid)}` : "/api/camps/materials",
      { method: editingMaterial ? "PUT" : "POST", body: JSON.stringify(body) });
    document.getElementById("materialOverlay").classList.remove("open");
    showBanner("campsBanner", `"${saved.name}" saved.`, "success");
    await loadCamps();
  } catch (error) {
    showBanner("materialError", error.message, "error");
    button.disabled = false;
  }
});

document.getElementById("campsWeek").addEventListener("change", (e) => {
  campsWeek = e.target.value === "all" ? "" : e.target.value.slice(1);
  renderCamps();
});
document.getElementById("campsSearch").addEventListener("input", renderCamps);
document.getElementById("deleteCampsBtn").addEventListener("click", () => {
  const shown = campsShown();
  const uids = shown.flatMap((g) => g.kids.map((k) => k.uid));
  if (uids.length) removeCampSignups(uids, "Remove all camps shown?",
    `Remove ${shown.map((g) => `${g.camp} (${campTitle(g)})`).join(", ")}: ${plural(uids.length, "sign-up")}, with their nicknames and class codes?\n\nCamp materials are kept, and children on the Ninjas page are not touched.`);
});

// ---- Import: pick the file, review, apply what is ticked ----

document.getElementById("importCampsBtn").addEventListener("click", () => document.getElementById("importCampsFile").click());
document.getElementById("importCampsFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  hideBanner("campsBanner");
  try {
    openCampReview(await apiUpload("/api/camps/import", file));
  } catch (error) {
    showBanner("campsBanner", error.message, "error");
  } finally {
    e.target.value = "";
  }
});

function openCampReview(result) {
  campReview = { add: [], update: [], remove: [] };   // [{ box, value }]
  hideBanner("campReviewError");
  document.getElementById("campReviewSummary").textContent =
    `${plural(result.total, "sign-up")} found on ${result.sheets.join(", ")}.` + (result.same ? ` ${result.same} already here with no changes.` : "");
  const lists = document.getElementById("campReviewLists");
  lists.innerHTML = "";

  if (result.warnings.length) {
    lists.appendChild(el("div", { class: "review-head", text: "Worth checking" }));
    lists.appendChild(el("ul", { class: "camp-warnings" }, result.warnings.map((w) => el("li", { text: w }))));
  }
  const section = (kind, title, note, items, checked, describe) => {
    if (!items.length) return;
    const all = el("input", { type: "checkbox" });
    all.checked = checked;
    const boxes = [];
    lists.appendChild(el("div", { class: "review-head" }, [el("label", {}, [all, el("span", { text: `${title} (${items.length})` })])]));
    if (note) lists.appendChild(el("p", { class: "muted", text: note }));
    const list = el("div", { class: "review-list" });
    let lastCamp = null;
    items.forEach((item) => {
      const camp = `${item.camp} \u00b7 ${campTitle(item)}`;
      if (camp !== lastCamp) list.appendChild(el("div", { class: "camp-review-camp", text: camp }));
      lastCamp = camp;
      const box = el("input", { type: "checkbox" });
      box.checked = checked;
      box.addEventListener("change", () => { all.checked = boxes.every((b) => b.checked); updateCampReview(); });
      boxes.push(box);
      campReview[kind].push({ box, value: item });
      list.appendChild(el("label", { class: "review-row" }, [box, el("span", { class: "person-name", text: item.name }), el("span", { class: "sessions-cell muted", text: describe(item) })]));
    });
    all.addEventListener("change", () => { boxes.forEach((b) => { b.checked = all.checked; }); updateCampReview(); });
    lists.appendChild(list);
  };
  const byCamp = (items) => items.slice().sort((a, b) => (a.start_date || "").localeCompare(b.start_date || "") ||
    timeSlotSortKey(a.time_slot) - timeSlotSortKey(b.time_slot) || a.camp.localeCompare(b.camp) || a.name.localeCompare(b.name));
  const contact = (s) => [s.age && `age ${s.age}`, s.parent_name, s.email || "no email", s.phone].filter(Boolean).join(" \u00b7 ");
  const labels = window.ninjaCamps.FIELD_LABELS;
  section("add", "New sign-ups", "", byCamp(result.add), true, contact);
  section("update", "Changes", "Already here, but different in this file.", byCamp(result.update), true,
    (u) => u.changes.map((c) => `${labels[c.field]}: ${c.from || "(blank)"} \u2192 ${c.to}`).join("; "));
  section("remove", "Not in this file any more", "Here for a week and time this file covers, but not in it. Tick a child to remove them from that camp.", byCamp(result.missing), false, contact);
  updateCampReview();
  document.getElementById("campReviewOverlay").classList.add("open");
}

function updateCampReview() {
  const n = (kind) => campReview[kind].filter((x) => x.box.checked).length;
  const parts = [[n("add"), "add"], [n("update"), "change"], [n("remove"), "remove"]].filter(([count]) => count).map(([count, word]) => `${word} ${count}`);
  const button = document.getElementById("campReviewSubmit");
  button.disabled = !parts.length;
  button.textContent = parts.length ? parts.join(", ").replace(/^./, (c) => c.toUpperCase()) : "Nothing to apply";
}

document.getElementById("campReviewCancel").addEventListener("click", () => document.getElementById("campReviewOverlay").classList.remove("open"));
document.getElementById("campReviewSubmit").addEventListener("click", async () => {
  const ticked = (kind) => campReview[kind].filter((x) => x.box.checked).map((x) => x.value);
  const button = document.getElementById("campReviewSubmit");
  button.disabled = true;
  try {
    const done = await api("/api/camps/import/confirm", { method: "POST", body: JSON.stringify({
      add: ticked("add"), remove: ticked("remove").map((r) => r.uid),
      update: ticked("update").map((u) => ({ uid: u.uid, fields: Object.fromEntries(u.changes.map((c) => [c.field, c.to])) })),
    }) });
    document.getElementById("campReviewOverlay").classList.remove("open");
    showBanner("campsBanner", `Camp schedule imported: ${done.added} added, ${done.updated} changed, ${done.removed} removed.`, "success");
    await loadCamps();
  } catch (error) {
    showBanner("campReviewError", error.message, "error");
    updateCampReview();
  }
});

// ---- Email all parents of one camp ----

function setCampTemplate(id) {
  const t = emailTemplates().find((x) => x.id === id) || emailTemplates()[0];
  campMail.template = t;
  document.getElementById("campEmailTemplate").value = t.id;
  document.getElementById("campEmailSubject").value = t.subject;
  document.getElementById("campEmailBody").value = t.body;
}

function openCampEmail(group) {
  campMail = { group, opened: new Set(), blanks: {}, template: null };
  hideBanner("campEmailBanner");
  document.getElementById("campEmailTitle").textContent = `Email all parents: ${group.camp}, ${campTitle(group)}`;
  const select = document.getElementById("campEmailTemplate");
  select.innerHTML = "";
  emailTemplates().filter((t) => t.id !== "missed" && (group.tinkercad || !window.ninjaParentEmail.isTinkercadTemplate(t))).forEach((t) => select.appendChild(el("option", { value: t.id, text: t.label })));
  setCampTemplate(group.tinkercad ? window.ninjaParentEmail.CAMP_ID : window.ninjaParentEmail.CAMP_FILES_ID);
  document.getElementById("campEmailBlanks").innerHTML = "";
  renderCampEmail();
  document.getElementById("campEmailOverlay").classList.add("open");
}

function campEmailText() {
  const mail = window.ninjaParentEmail;
  const text = { subject: document.getElementById("campEmailSubject").value, body: document.getElementById("campEmailBody").value, blanks: {} };
  mail.findBlanks(text.subject, text.body).forEach((label) => {
    const raw = campMail.blanks[label.toLowerCase()] || "";
    text.blanks[label] = emailBlankIsDate(label) ? mail.niceDate(raw) : raw;
  });
  return text;
}

// One box per [square bracket], rebuilt only when the list changes so typing keeps its place.
function renderCampBlanks(labels) {
  const box = document.getElementById("campEmailBlanks");
  document.getElementById("campEmailBlanksField").style.display = labels.length ? "" : "none";
  if ([...box.querySelectorAll("input")].map((i) => i.dataset.label).join("\n") === labels.join("\n") && box.children.length) return;
  box.innerHTML = "";
  labels.forEach((label) => {
    const input = el("input", { type: emailBlankIsDate(label) ? "date" : "text", "data-label": label, placeholder: label });
    input.value = campMail.blanks[label.toLowerCase()] || "";
    input.addEventListener("input", () => { campMail.blanks[label.toLowerCase()] = input.value; renderCampEmail(); });
    box.appendChild(el("label", { class: "email-blank" }, [el("span", { text: label }), input]));
  });
}

function renderCampEmail() {
  const mail = window.ninjaParentEmail, camps = window.ninjaCamps, { group, opened } = campMail;
  const text = campEmailText();
  renderCampBlanks(Object.keys(text.blanks));
  const choice = savedEmailChoice();
  const families = camps.campFamilies(group).map((f) => ({ f, message: camps.campEmail(group, f, text) }));
  const ready = families.filter(({ f, message }) => f.emails.length && !message.missing.length);
  const left = ready.filter(({ f }) => !opened.has(f.key)).length;
  const noEmail = families.filter(({ f }) => !f.emails.length).length;
  const waiting = families.length - ready.length - noEmail;
  document.getElementById("campEmailSummary").textContent =
    `${plural(group.kids.length, "child", "children")} in ${plural(families.length, "family", "families")}: ${plural(ready.length, "email")} ready` +
    ` (each with ${mail.RECORD_BCC} in Bcc for our records)` + (waiting ? `, ${waiting} still missing something` : "") + (noEmail ? `, ${noEmail} with no parent email` : "") + ".";
  const next = document.getElementById("campEmailNext");
  next.textContent = left ? `Open next email (${left} left)` : ready.length ? "All ready emails opened" : "No emails ready yet";
  next.disabled = !left;

  const list = document.getElementById("campEmailList");
  list.innerHTML = "";
  families.forEach(({ f, message }) => {
    const names = f.kids.map((k) => k.name).join(", ");
    const sent = [...new Set(f.kids.map((k) => linkSentText(k.email_sent)))].filter(Boolean).join(", ");
    const who = el("div", { class: "all-links-who" }, [
      el("b", { text: names }),
      el("div", { class: "muted", text: `${f.parentName ? f.parentName + " \u00b7 " : ""}${f.emails.join(", ") || "no parent email in the file"}` }),
      el("div", { class: "muted", text: sent ? `Last emailed: ${sent}` : "Not emailed yet" }),
    ]);
    if (message.missing.length) who.appendChild(el("div", { class: "email-warning", text: `Still needed: ${message.missing.join(", ")}` }));
    const actions = el("div", { class: "all-links-actions" });
    if (!message.missing.length) {
      if (f.emails.length) {
        const done = opened.has(f.key);
        const a = el("a", { class: "btn-primary btn-small camp-email-open" + (done ? " opened" : ""), text: done ? "\u2713 Opened" : "Email",
          href: mail.composeLink(choice, { to: f.emails, bcc: [mail.RECORD_BCC], subject: message.subject, body: message.body }) });
        if (choice !== "mailto") { a.target = "_blank"; a.rel = "noopener"; }
        a.addEventListener("click", async () => {
          opened.add(f.key);
          if (choice !== "mailto") copyRecordBcc("campEmailBanner");
          setTimeout(renderCampEmail, 0);   // redrawn after the click has opened the email
          try {
            const { at } = await api("/api/camps/email-sent", { method: "POST", body: JSON.stringify({ uids: f.kids.map((k) => k.uid) }) });
            f.kids.forEach((k) => { k.email_sent = at; });
            renderCampEmail();
          } catch (error) {
            showBanner("campEmailBanner", "The email opened, but its date could not be saved: " + error.message, "error");
          }
        });
        actions.appendChild(a);
      }
      const copy = el("button", { class: "btn-secondary btn-small", type: "button", text: "Copy message" });
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(`${message.subject}\n\n${message.body}`);
          showBanner("campEmailBanner", `Message for ${names} copied.`, "success");
        } catch (_) {
          showBanner("campEmailBanner", "This browser would not copy.", "error");
        }
      });
      actions.appendChild(copy);
    }
    list.appendChild(el("div", { class: "all-links-row" + (opened.has(f.key) ? " done" : "") }, [who, actions]));
  });
}

["campEmailSubject", "campEmailBody"].forEach((id) => document.getElementById(id).addEventListener("input", renderCampEmail));
document.getElementById("campEmailTemplate").addEventListener("change", async (e) => {
  const { subject, body } = campEmailText(), t = campMail.template, id = e.target.value;
  if ((subject !== t.subject || body !== t.body) && !(await confirmDialog("Replace your message?", "Replace the subject and message with the template you picked?"))) {
    e.target.value = t.id;
    return;
  }
  setCampTemplate(id);
  renderCampEmail();
});
document.getElementById("campEmailNext").addEventListener("click", () => {
  const link = document.querySelector("#campEmailList .camp-email-open:not(.opened)");
  if (link) link.click();
});
document.getElementById("campEmailClose").addEventListener("click", () => {
  document.getElementById("campEmailOverlay").classList.remove("open");
  renderCamps(); // the new "last emailed" dates
});

// ================================================================
// INIT
// ================================================================

async function init() {
  settings = await api("/api/settings");
  renderSettingsForm();
  try { messageTemplates = await api("/api/message-templates"); } catch (_) { messageTemplates = null; }
  renderTemplateEditor();
  const current = document.querySelector(".tab-btn.active");
  showPage(current ? current.dataset.group : "ninjas");
}

init();

// Used by the Security tab after the data is replaced (restore / import an old database):
// forget any ticked rows and reload the screens from the new data.
// ---- Admin and regular accounts (js/core/role.js; the real rules are in supabase/schema.sql).
// Anything with class "admin-only" is hidden for regular accounts (css/lock.css); "staff-note" is
// the "Only an admin can..." text they see instead. main.js calls this again when the role changes.
function isAdminNow() { return !window.ninjaRole || window.ninjaRole.isAdmin(); }
window.ninjaApplyRole = function () {
  const admin = isAdminNow();
  document.body.classList.toggle("is-admin", admin);
  document.body.classList.toggle("is-staff", !admin);
  document.getElementById("leadsTabBtn").textContent = admin ? "Leads" : "Upcoming GBS";
  if (!admin) { leadsView = "upcoming"; leadsDuplicatesOnly = false; applyLeadsView(); }
  document.querySelectorAll("#settingsFields textarea").forEach((t) => { t.readOnly = !admin; });
  document.querySelectorAll("#templateList input, #templateList textarea, #missedTextSetting").forEach((t) => { t.readOnly = !admin; });
  if (!admin && document.querySelector('.tab-btn[data-group="admin"].active, .tab-btn[data-group="camps"].active')) showPage("ninjas");
};
window.ninjaApplyRole();

window.ninjaReload = async function () {
  leadsSelected.clear();
  beltsSelected.clear();
  activeSelected.clear();
  await init();
};
