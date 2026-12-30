// Start-up: checks the browser, loads the SQLite engine, signs the person in, loads the shared data
// and starts the screens. Read this first to see how the pieces fit:
//
//   sync/supabase.js  login + table access     sync/sync.js   keeps the local copy and the server in step
//   sync/login.js     sign-in screens          core/db.js     tables + SQL helpers (local working copy)
//   api/*             the old Flask routes     app.js         the screens (original UI)
//   sync/account_panel.js  the Account tab     sync/config.js  your Supabase address + key
//   help/help_page.js      the Help page (user guide in help/guide.md)
//   core/updater.js        loads a new version of the site in tabs left open
//   core/role.js           admin or regular account     sync/admin_panel.js  the Admin page

import { setStorageScope, prefs } from "./core/storage.js";
import { loadEngine } from "./core/engine.js";
import { openEmptyForSync } from "./core/db.js";
import { startAutoLock } from "./core/autolock.js";
import { startUpdater, takeKept } from "./core/updater.js";
import { handleRequest, onDataChanged } from "./api/index.js";
import { setPrintFileSource } from "./api/prints.js";
import { setCampFileSource } from "./api/camps.js";
import { SupabaseClient, switchableStore } from "./sync/supabase.js";
import { Sync } from "./sync/sync.js";
import { showLogin, showChoosePassword, showMessage, hideLogin } from "./sync/login.js";
import { initAccountPanel } from "./sync/account_panel.js";
import { initAdminPanel } from "./sync/admin_panel.js";
import { isAdmin, getProfile, onProfileChange } from "./core/role.js";
import { noticeDialog } from "./core/dialog.js";
import { initHelpPage } from "./help/help_page.js";
import * as parentEmail from "./lib/parent_email.js";
import * as parentPortal from "./lib/parent_portal.js";
import * as camps from "./lib/camps.js";
import * as campMaterials from "./lib/camp_materials.js";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./sync/config.js";

// Don't run inside someone else's page (click-jacking). GitHub Pages can't send the header for this.
if (window.top !== window.self) {
  document.documentElement.replaceChildren();
  throw new Error("This page cannot be shown inside a frame.");
}

const scope = "ninja" + location.pathname.replace(/index\.html$/, "").replace(/\/*$/, "/");
setStorageScope(scope);

/** An invite or password-reset link puts the one-time login in the address after "#". */
function takeLinkTokens() {
  const hash = location.hash.replace(/^#/, "");
  if (!hash) return null;
  const q = new URLSearchParams(hash);
  if (!q.get("access_token") && !q.get("error_description")) return null;
  history.replaceState(null, "", location.pathname + location.search);   // don't leave tokens in the address bar
  if (q.get("error_description")) return { error: q.get("error_description").replace(/\+/g, " ") };
  return { access_token: q.get("access_token"), refresh_token: q.get("refresh_token"), expires_in: q.get("expires_in"), invite: q.get("type") === "invite" };
}

// Reloading now would lose one of these: a window that is open, a JR note not saved yet, or the
// "choose a password" screen (its link works only once).
const unsentNote = () => [...document.querySelectorAll("[data-draft]")].some((t) => t.value.trim());
const halfDone = () => unsentNote() || !!document.querySelector(".modal-overlay.open, #newPw");

async function main() {
  const updater = startUpdater({ halfDone });
  if (await updater.first) return;   // opened from old saved files: already reloading with the new ones
  let kept = takeKept();
  if (!window.isSecureContext || !window.crypto || typeof WebAssembly !== "object") {
    return showMessage("This browser can't run the app securely. Open it over https:// in an up-to-date Chrome, Edge, Firefox or Safari.");
  }
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return showMessage("The team database isn't connected yet. Open js/sync/config.js and fill in your Supabase URL and key (see SETUP.md).");
  }
  try { await loadEngine(); } catch (error) { return showMessage("Could not start the database engine: " + error.message); }

  const store = switchableStore(scope + ".login");
  const client = new SupabaseClient({ url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY, store });

  const link = takeLinkTokens();
  let notice = "";
  if (link && link.error) notice = "That link didn't work: " + link.error + " Ask for a new one.";
  else if (link) { await showChoosePassword(client, link, { invite: link.invite }); }

  for (;;) {
    if (!client.signedIn) {
      kept = {};
      await showLogin(client, store, { notice });
      showMessage("Loading the team's data...");
      if (await updater.lookNow()) return;   // published while this screen was open: reloading, still signed in
    }
    notice = "";
    showMessage("Loading the team's data...");
    openEmptyForSync();
    const sync = new Sync(client, { intervalMs: Math.max(1000, Number(prefs.get("pollMs", 15000)) || 15000), hidden: () => document.hidden });
    try {
      await sync.start();
      return begin(client, sync, store, updater, kept);
    } catch (error) {
      sync.stop();
      if (error.code === "NO_SESSION" || error.status === 401) { notice = "Please sign in again."; continue; }
      if (error.code === "LOCKED") { await client.signOut(); notice = error.message; continue; }
      if (error.status === 404 || /relation|schema cache/i.test(error.message || "")) {
        return showMessage("Signed in, but the database tables aren't set up. Run supabase/schema.sql in Supabase (see SETUP.md). Details: " + error.message);
      }
      if (error.code === "NETWORK") {   // often just a computer waking up: keep trying
        showMessage("Can't reach the server. Check the internet connection. Trying again every few seconds...", { retry: () => location.reload() });
        await new Promise((resolve) => { setTimeout(resolve, 5000); window.addEventListener("online", resolve, { once: true }); });
        continue;
      }
      return showMessage("Could not load the team's data: " + error.message, { retry: () => location.reload() });
    }
  }
}

async function begin(client, sync, store, updater, kept) {
  onDataChanged(() => sync.request());
  setPrintFileSource((id) => sync.fetchLate("print_queue", id));   // model files are downloaded when opened
  setCampFileSource((uid) => sync.fetchLate("camp_materials", uid));   // and camp materials
  window.ninjaApi = (method, path, body, file) => handleRequest(method, path, body, file);
  window.ninjaUserEmail = client.email || ""; // default author name on JR notes
  window.ninjaParentEmail = parentEmail; // "Email parents" window on the Ninjas page (js/app.js)
  window.ninjaCamps = { ...camps, ...campMaterials }; // Camps page (js/app.js)
  window.ninjaRole = { isAdmin, getProfile }; // admin-only buttons in js/app.js
  // "Parent link" on a JR card: the Ninja's parent code (parent_code / parent_code_off in supabase/schema.sql).
  window.ninjaParentAccess = {
    ...parentPortal,
    code: (uid, makeNew = false) => client.rest("rpc/parent_code", { method: "POST", body: { p_ninja_uid: uid, p_make_new: !!makeNew } }),
    turnOff: (uid) => client.rest("rpc/parent_code_off", { method: "POST", body: { p_ninja_uid: uid } }),
  };

  let leaving = false;
  async function signOut() {
    if (leaving) return;
    leaving = true;
    sync.stop();
    try { await Promise.race([sync.syncNow(), new Promise((r) => setTimeout(r, 4000))]); } catch (_) { /* best effort */ }
    await client.signOut();
    location.reload();
  }

  // Status pill in the top bar.
  const statusEl = document.getElementById("saveStatus");
  function updateBar() {
    const s = sync.state;
    statusEl.dataset.state = s === "error" ? "error" : s === "synced" ? "saved" : "pending";
    statusEl.textContent = s === "synced" ? "Synced" : s === "syncing" ? "Syncing..." : s === "error" ? "NOT SAVED - offline?" : "";
    statusEl.title = s === "error" && sync.lastError ? String(sync.lastError.message) : "";
  }
  sync.onStatus(updateBar);
  updateBar();

  // The shared database refused a change (an admin-only action): it has been put back; say why.
  sync.onRefused((messages) => {
    noticeDialog("Not saved", messages.join("\n") + "\n\nThat change was undone. Ask an admin if it needs doing.");
  });
  // An admin locked this account: stop and go back to the sign-in screen.
  sync.onLocked(async (error) => {
    leaving = true;
    await client.signOut();
    showMessage(error.message, { retry: () => location.reload() });
  });
  document.getElementById("lockNowBtn").textContent = "Sign out";
  document.getElementById("lockNowBtn").title = "Send any changes and sign out";
  document.getElementById("lockNowBtn").addEventListener("click", signOut);
  const nudge = document.getElementById("backupNudge");
  if (nudge) nudge.remove();

  // Don't lose work: warn if the tab is closed while changes haven't reached the server.
  window.addEventListener("beforeunload", (e) => {
    if (!leaving && sync.unsynced) { e.preventDefault(); e.returnValue = ""; }
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync.syncNow(); });
  window.addEventListener("online", () => sync.syncNow());

  // The original screens (js/app.js) start themselves when loaded.
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "js/app.js";
    script.onload = resolve;
    script.onerror = () => reject(new Error("Could not load the app screens (js/app.js)."));
    document.body.appendChild(script);
  });
  // app.js stopped part-way (its last step makes ninjaReload): never show empty screens as if there were no data.
  if (typeof window.ninjaReload !== "function") throw new Error("the screens didn't load. Refresh this page to try again.");
  hideLogin();

  // A teammate changed something: refresh the screens, but never while you're typing, in a dialog,
  // or have a JR note written but not saved yet.
  let waiting = false;
  function busy() {
    const a = document.activeElement;
    return unsentNote() || !!document.querySelector(".modal-overlay.open") ||
      (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.closest("#app"));
  }
  function refreshWhenIdle() {
    if (busy()) { waiting = true; return; }
    waiting = false;
    window.ninjaReload();
  }
  sync.onRemoteChange(refreshWhenIdle);
  setInterval(() => { if (waiting) refreshWhenIdle(); }, 3000);

  initAccountPanel({ client, sync, signOut, refreshApp: () => window.ninjaReload() });
  window.ninjaAdminPanel = initAdminPanel({ client, sync, refreshApp: () => window.ninjaReload() });
  // Made admin / regular on the Admin page by someone else: show or hide the admin-only buttons
  // now, and redraw the screens (regular accounts see fewer leads and no email addresses).
  onProfileChange(() => {
    if (window.ninjaApplyRole) window.ninjaApplyRole();
    refreshWhenIdle();
  });
  initHelpPage();
  startAutoLock(signOut, { lastActive: kept.lastActivity });

  // Back to the page that was open before an automatic update.
  const tab = kept.page && document.querySelector(`.tab-btn[data-group="${kept.page}"]`);
  if (tab && tab.offsetParent) tab.click();
  updater.guard({
    unsent: () => leaving || sync.hasUnsentChanges(),
    keep() {
      leaving = true;   // everything is sent, so no "leave this page?" question
      const open = document.querySelector(".tab-btn.active");
      return { page: open ? open.dataset.group : "" };
    },
  });
}

main().catch((error) => showMessage("Something went wrong while starting: " + (error && error.message ? error.message : error)));
