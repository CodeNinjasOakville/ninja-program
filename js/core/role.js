// Who is signed in: an admin or a regular account (and whether an admin locked them).
//
// The real rules are in the shared database (supabase/schema.sql: guard_admin_only, is_member,
// the policies on leads and lead_messages), so they hold even if someone gets around this app. This file only lets the screens
// and routes say "Only an admin can..." straight away instead of waiting for the server to refuse.
// The profile is read from the server at sign-in and on every sync (js/sync/sync.js), so a change
// made on the Admin page reaches everyone within a few seconds.

import { ApiError } from "../lib/util.js";

// No shared database (tests, the old local version): nothing is restricted.
let profile = { email: "", role: "admin", locked: false };
const listeners = [];

export function getProfile() { return { ...profile }; }
export function isAdmin() { return profile.role === "admin" && !profile.locked; }

/** Called by sync with the server's answer. Tells the screens when something changed. */
export function setProfile(next) {
  const clean = { email: String((next && next.email) || ""), role: next && next.role === "admin" ? "admin" : "staff", locked: !!(next && next.locked) };
  const changed = clean.role !== profile.role || clean.locked !== profile.locked;
  profile = clean;
  if (changed) listeners.forEach((fn) => fn(getProfile()));
}

export function onProfileChange(fn) { listeners.push(fn); }

/** For routes: throws a 403 with a message staff can read, e.g. requireAdmin("delete leads"). */
export function requireAdmin(what) {
  if (!isAdmin()) throw new ApiError(`Only an admin can ${what}. Ask an admin if this needs doing.`, 403);
}
