// Keeps tabs that stay open for days or weeks on the newest version of the website.
//
// GitHub Pages stamps every file with the time of the latest publish (Last-Modified), so there is no
// version number to keep up to date: if the server's index.html is newer than the one this tab was
// opened with, the site was updated. Then every file is downloaded fresh (browsers keep saved copies
// for 10 minutes, and old and new files must not be mixed) and the page reloads.
//
// It never interrupts: not while the tab is being used, not over something half-done (an open window,
// typed text, ticked rows), and never while a change hasn't reached the shared database.

import { prefs } from "./storage.js";

const MINUTE = 60 * 1000;
export const CHECK_EVERY = 5 * MINUTE;      // how often an open tab looks for a new version
export const QUIET_FOR = 5 * MINUTE;        // no clicks or typing for this long = not being used
export const FORGOTTEN_AFTER = 240 * MINUTE; // after this long, an open window or typed text doesn't hold it up
const RETRY_AFTER = 10 * MINUTE;            // don't reload for the same version more often than this
const KEPT = "ninja.afterUpdate";           // sessionStorage: what to put back after the reload
const TRIED = "ninja.updateTried";

/** May the page reload now? idle = ms since the last click or key press. */
export function mayUpdate({ idle, unsent, halfDone }) {
  if (unsent) return false;
  if (idle >= FORGOTTEN_AFTER) return true;
  return idle >= QUIET_FOR && !halfDone;
}

/** Is `latest` worth reloading for? `tried` = { version, at } of the last reload made for an update. */
export function isNewer({ latest, running, tried, now }) {
  if (!latest || latest <= running) return false;
  return !(tried && tried.version === latest && now - tried.at < RETRY_AFTER);
}

const readTab = (key) => { try { return JSON.parse(sessionStorage.getItem(key)); } catch (_) { return null; } };
const writeTab = (key, value) => { try { sessionStorage.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; } };

const pageUrl = () => location.href.split("#")[0];

/** When the website was last published (ms), or 0 if that can't be told (offline, for example). */
async function latestVersion() {
  try {
    const res = await fetch(pageUrl(), { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(4000) });
    return res.ok ? Date.parse(res.headers.get("last-modified")) || 0 : 0;
  } catch (_) { return 0; }
}

// Replace the browser's saved copy of every file this page uses. False if the connection dropped, or if
// some file is still the old one (a publish reaches GitHub's servers a few seconds apart).
async function downloadFresh(version) {
  const urls = new Set([pageUrl(), new URL("js/app.js", document.baseURI).href]);
  performance.getEntriesByType("resource").forEach((entry) => {
    const url = new URL(entry.name);
    if (url.origin === location.origin && /\.(js|css|wasm|html|md|json)$/.test(url.pathname)) urls.add(url.href);
  });
  try {
    const current = await Promise.all([...urls].map(async (url) => {
      const res = await fetch(url, { cache: "reload" });
      await res.arrayBuffer();
      return !res.ok || Date.parse(res.headers.get("last-modified")) >= version;   // not ok: a file the new version dropped
    }));
    return current.every(Boolean);
  } catch (_) { return false; }
}

// Text typed or boxes ticked on the page. Search boxes don't count: nothing is lost with them.
const touched = new Set();
function somethingTyped() {
  for (const box of touched) {
    const filled = box.type === "checkbox" ? box.checked : String(box.value || "").trim();
    if (!box.isConnected || !filled) touched.delete(box);
  }
  return touched.size > 0;
}

/**
 * Starts looking for new versions (also on the sign-in screen).
 *   halfDone()      true while something on the screen would be lost by reloading
 *   first           promise: true if the page is already reloading because it opened with old files
 *   lookNow()       the same check again. Used right after sign-in: js/app.js is only loaded then, so a
 *                   sign-in screen left open from an older version would get screens that don't fit its page
 *   guard({ unsent(), keep() })   after sign-in: changes not sent yet / what to put back afterwards
 */
export function startUpdater({ halfDone }) {
  const running = Date.parse(document.lastModified) || Date.now();
  let guards = { unsent: () => false, keep: () => ({}) };
  let lastActivity = Date.now(), working = false;

  ["pointerdown", "keydown", "wheel", "touchstart"].forEach((name) =>
    window.addEventListener(name, () => { lastActivity = Date.now(); }, { capture: true, passive: true }));
  ["input", "change"].forEach((name) => window.addEventListener(name, (e) => {
    const box = e.target;
    if (box.closest && box.closest("#app") && /^(INPUT|TEXTAREA)$/.test(box.tagName) && !/Search$/i.test(box.id)) touched.add(box);
  }, { capture: true }));

  const ready = (idle) => mayUpdate({ idle, unsent: guards.unsent(), halfDone: halfDone() || somethingTyped() });

  async function reloadFor(version, stillReady) {
    if (!(await downloadFresh(version)) || !stillReady()) return false;
    if (!writeTab(TRIED, { version, at: Date.now() })) return false;   // without this note it could reload for ever
    prefs.set("filesFrom", version);
    writeTab(KEPT, { ...guards.keep(), lastActivity });
    location.reload();
    return true;
  }

  async function look() {
    const startedAt = Date.now(), idle = startedAt - lastActivity;
    if (working || !ready(idle)) return;
    working = true;
    try {
      const latest = await latestVersion();
      if (!isNewer({ latest, running, tried: readTab(TRIED), now: Date.now() })) return;
      // Someone coming back to a forgotten tab and clicking right away doesn't put the update off,
      // but a window they opened or something they typed in that moment does.
      await reloadFor(latest, () => ready(lastActivity > startedAt ? QUIET_FOR : idle));
    } finally { working = false; }
  }

  // Just opened: nothing to interrupt yet. The browser may have put the page together from saved files
  // of an older version, so also compare with the version whose files were last downloaded here.
  async function lookNow() {
    const latest = await latestVersion();
    const from = Math.min(running, Number(prefs.get("filesFrom", running)) || running);
    if (isNewer({ latest, running: from, tried: readTab(TRIED), now: Date.now() })) return reloadFor(latest, () => true);
    if (latest && latest === from) prefs.set("filesFrom", latest);
    return false;
  }

  const first = lookNow().catch(() => false);
  setInterval(look, CHECK_EVERY);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) look(); });
  window.addEventListener("online", look);
  return { first, lookNow: () => lookNow().catch(() => false), guard(g) { guards = g; } };
}

/** What was kept for after the update's reload (once): { page, lastActivity } or {}. */
export function takeKept() {
  const kept = readTab(KEPT) || {};
  try { sessionStorage.removeItem(KEPT); } catch (_) { /* ignore */ }
  return kept;
}
