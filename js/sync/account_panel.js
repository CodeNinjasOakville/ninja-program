// The "Account" tab: who is signed in (and whether they are an admin), sync status, password,
// auto sign-out. The whole-database tools (download / replace the .db) are on the Admin page
// (admin_panel.js).

import { h, formatWhen } from "../core/dom.js";
import { askDialog } from "../core/dialog.js";
import { getProfile, onProfileChange } from "../core/role.js";
import { AUTOLOCK_CHOICES, getAutolockMinutes, setAutolockMinutes } from "../core/autolock.js";
import { MIN_PASSWORD_LENGTH } from "./login.js";

export function initAccountPanel({ client, sync, signOut, refreshApp }) {
  const root = document.getElementById("securityRoot");
  const flash = h("div", { class: "banner", role: "status" });
  const say = (message, type = "success") => {
    flash.textContent = message;
    flash.className = `banner show ${type === "error" ? "error" : "success"}`;
    flash.scrollIntoView({ block: "nearest" });
  };
  async function run(button, fn) {
    button.disabled = true;
    try { await fn(); } catch (error) { say(error && error.message ? error.message : "Something went wrong.", "error"); }
    finally { button.disabled = false; refresh(); }
  }
  const action = (label, cls, fn) => {
    const button = h("button", { type: "button", class: cls }, label);
    button.addEventListener("click", () => run(button, fn));
    return button;
  };
  const card = (title, ...children) => h("div", { class: "settings-card sec-card" }, [h("h2", {}, title), ...children]);

  const who = h("p", { class: "sec-status" });
  const syncLine = h("p", { class: "backup-line" });

  const syncBtn = action("Sync now", "btn-secondary", async () => {
    await sync.syncNow();
    if (sync.state === "error") throw sync.lastError;
    say("Everything is up to date.");
  });

  const changePw = action("Change my password...", "btn-secondary", async () => {
    const v = await askDialog({
      title: "Change password", confirmText: "Change password",
      message: "This changes the password for your own login only.",
      fields: [
        { id: "next", label: `New password (at least ${MIN_PASSWORD_LENGTH} characters)`, type: "password", autocomplete: "new-password", required: true, hint: "Tip: four or more random words joined together." },
        { id: "again", label: "New password again", type: "password", autocomplete: "new-password", required: true },
      ],
    });
    if (!v) return;
    if (v.next !== v.again) throw new Error("The two new passwords don't match.");
    if (v.next.length < MIN_PASSWORD_LENGTH) throw new Error(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
    await client.changePassword(v.next);
    say("Password changed.");
  });

  const select = h("select", { id: "autolockSelect" }, AUTOLOCK_CHOICES.map((c) => h("option", { value: String(c.minutes) }, c.label)));
  select.value = String(getAutolockMinutes());
  if (select.value !== String(getAutolockMinutes())) select.value = "60";
  select.addEventListener("change", () => {
    setAutolockMinutes(select.value);
    say(Number(select.value) === 0 ? "Auto sign-out is off. Anyone using this device can see the data until you sign out." : "Auto sign-out updated.");
  });

  const out = action("Sign out", "btn-secondary", async () => { await signOut(); });

  root.replaceChildren(
    flash,
    card("You", who, h("div", { class: "button-row" }, [changePw, out])),
    card("Sync", h("p", { class: "muted" }, "Changes are saved to the shared database a moment after you make them, and teammates' changes appear automatically."), syncLine, h("div", { class: "button-row" }, [syncBtn])),
    card("Auto sign-out", h("p", { class: "muted" }, "Signs you out and clears the screen when this device hasn't been used for a while."), h("div", { class: "button-row" }, [select]))
  );

  function refresh() {
    const admin = getProfile().role === "admin";
    who.replaceChildren(`Signed in as ${client.email || "(unknown)"}`, h("span", { class: "role-badge" + (admin ? " admin" : "") }, admin ? "Admin" : "Regular account"),
      admin ? "" : h("span", { class: "muted" }, " - some things (deleting leads, taking Ninjas off the roster, Settings, Drive folders) are for admins only."));
    const s = sync.state;
    syncLine.textContent = s === "error"
      ? `Not synced: ${sync.lastError ? sync.lastError.message : "unknown problem"} Your changes are kept on this screen and will be retried.`
      : s === "syncing" ? "Syncing..." : sync.lastSyncedAt ? `Last synced: ${formatWhen(sync.lastSyncedAt)}` : "Not synced yet.";
    syncLine.className = "backup-line" + (s === "error" ? " due" : "");
  }
  sync.onStatus(refresh);
  onProfileChange(refresh);
  refresh();
  return { refresh };
}
