// The "Admin" page (admins only): team members (make admin / regular, lock / unlock), the activity
// log (who did what, when, with Restore for deleted rows) and the whole-database tools that used to
// be on the Account tab. Every action here is checked again by the shared database
// (supabase/schema.sql), so a regular account gets nothing even if it opens this page somehow.

import { h, downloadBlob, readFileBytes, fileDate, formatWhen } from "../core/dom.js";
import { askDialog } from "../core/dialog.js";
import { exportDatabaseWith, describeImportable, replaceFromLegacy } from "../core/db.js";
import { isAdmin } from "../core/role.js";
import { ACTION_NAMES, SHEET_NAMES, canRestore, describeChange, loadActivity, loadTeam, restoreRow, setMember } from "./admin_data.js";

const PAGE_SIZE = 100;

export function initAdminPanel({ client, sync, refreshApp }) {
  const root = document.getElementById("adminRoot");
  if (!root) return { refresh() {} };
  const flash = h("div", { class: "banner", role: "status" });
  const say = (message, type = "success") => {
    flash.textContent = message;
    flash.className = `banner show ${type === "error" ? "error" : "success"}`;
    flash.scrollIntoView({ block: "nearest" });
  };
  async function run(button, fn) {
    if (button) button.disabled = true;
    try { await fn(); } catch (error) { say(error && error.message ? error.message : "Something went wrong.", "error"); }
    finally { if (button) button.disabled = false; }
  }
  const action = (label, cls, fn, title) => {
    const button = h("button", { type: "button", class: cls, title }, label);
    button.addEventListener("click", () => run(button, fn));
    return button;
  };
  const card = (title, ...children) => h("div", { class: "settings-card sec-card" }, [h("h2", {}, title), ...children]);
  const mustBeAdmin = () => { if (!isAdmin()) throw new Error("Only an admin can do this."); };

  // ------------------------------------------------------------ team members
  let team = [];
  const teamBox = h("div", { class: "admin-scroll" });

  function roleBadges(m) {
    return [
      h("span", { class: "role-badge" + (m.role === "admin" ? " admin" : "") }, m.role === "admin" ? "Admin" : "Regular"),
      m.locked ? h("span", { class: "role-badge locked" }, "Locked") : null,
    ];
  }

  function renderTeam() {
    const rows = team.map((m) => {
      const tools = h("td", {});
      if (m.is_me) {
        tools.appendChild(h("span", { class: "muted" }, "This is you"));
      } else {
        tools.appendChild(action(m.role === "admin" ? "Make regular" : "Make admin", "btn-secondary btn-small", async () => {
          mustBeAdmin();
          const toAdmin = m.role !== "admin";
          const ok = await askDialog({
            title: toAdmin ? "Make admin" : "Make regular account", confirmText: toAdmin ? "Make admin" : "Make regular", fields: [],
            message: toAdmin
              ? `${m.email} will be able to delete leads and Ninjas, change Settings and Drive folders, replace all data, see the activity log and manage the team.`
              : `${m.email} will keep doing everyday work, but can no longer delete leads or take Ninjas off the roster, change Settings or Drive folders, or use this page.`,
          });
          if (!ok) return;
          await setMember(client, m, { role: toAdmin ? "admin" : "staff" });
          say(`${m.email} is now ${toAdmin ? "an admin" : "a regular account"}. It applies within a few seconds.`);
          await refreshTeam();
        }));
        tools.appendChild(document.createTextNode(" "));
        tools.appendChild(action(m.locked ? "Unlock" : "Lock", m.locked ? "btn-secondary btn-small" : "btn-danger-outline btn-small", async () => {
          mustBeAdmin();
          if (!m.locked) {
            const ok = await askDialog({
              title: "Lock account", confirmText: "Lock", danger: true, fields: [],
              message: `${m.email} will be stopped within a few seconds: they can't see or change anything until an admin unlocks them. ` +
                "Their past work stays. (To remove a login for good, delete it in Supabase → Authentication → Users.)",
            });
            if (!ok) return;
          }
          await setMember(client, m, { locked: !m.locked });
          say(m.locked ? `${m.email} is unlocked.` : `${m.email} is locked.`);
          await refreshTeam();
        }));
      }
      return h("tr", { class: m.locked ? "is-locked" : "" }, [
        h("td", {}, [m.email || "(no email)", ...roleBadges(m)]),
        h("td", { class: "when" }, formatWhen(m.last_sign_in)),
        h("td", { class: "when" }, formatWhen(m.last_activity)),
        tools,
      ]);
    });
    teamBox.replaceChildren(h("table", { class: "admin-table" }, [
      h("thead", {}, h("tr", {}, [h("th", {}, "Login"), h("th", {}, "Last signed in"), h("th", {}, "Last change"), h("th", {}, "")])),
      h("tbody", {}, rows.length ? rows : [h("tr", {}, h("td", { colspan: "4", class: "muted" }, "No team members found."))]),
    ]));
    // Person filter for the log
    const keep = whoSel.value;
    whoSel.replaceChildren(h("option", { value: "" }, "Everyone"),
      ...team.map((m) => h("option", { value: m.email || "" }, m.email || "(no email)")),
      h("option", { value: "Automatic (emails)" }, "Automatic (emails)"),
      h("option", { value: "Supabase SQL Editor" }, "Supabase SQL Editor"));
    whoSel.value = keep;
  }

  async function refreshTeam() {
    team = await loadTeam(client);
    renderTeam();
  }

  // ------------------------------------------------------------ activity log
  const whoSel = h("select", { id: "adminLogWho", "aria-label": "Person" }, h("option", { value: "" }, "Everyone"));
  const sheetSel = h("select", { id: "adminLogSheet", "aria-label": "Sheet" }, h("option", { value: "" }, "Every sheet"),
    ...Object.entries(SHEET_NAMES).map(([t, name]) => h("option", { value: t }, name)));
  const actSel = h("select", { id: "adminLogAction", "aria-label": "What" }, h("option", { value: "" }, "Any change"),
    ...Object.entries(ACTION_NAMES).map(([a, name]) => h("option", { value: a }, name)));
  const daySel = h("input", { type: "date", id: "adminLogDay", "aria-label": "Day" });
  const logBody = h("tbody", {});
  const logNote = h("p", { class: "muted" });
  let logRows = [];
  const filters = () => ({ who: whoSel.value, table: sheetSel.value, action: actSel.value, day: daySel.value });

  function logRow(e) {
    const what = h("td", { class: "act-" + e.action }, ACTION_NAMES[e.action] || e.action);
    if (canRestore(e)) {
      what.append(h("br", {}), action("↩ Restore", "btn-secondary btn-small", async () => {
        mustBeAdmin();
        const ok = await askDialog({
          title: "Restore", confirmText: "Restore", fields: [],
          message: `Bring back "${e.label || "this row"}" (${SHEET_NAMES[e.table_name] || e.table_name}) for everyone?`,
        });
        if (!ok) return;
        await restoreRow(client, e);
        await sync.syncNow();
        await refreshApp();
        say(`Restored "${e.label || "the row"}".`);
        await refreshLog();
      }, "Undo this delete for everyone"));
    }
    return h("tr", {}, [
      h("td", { class: "when" }, formatWhen(e.at)),
      h("td", {}, e.who || "(unknown)"),
      what,
      h("td", {}, SHEET_NAMES[e.table_name] || e.table_name),
      h("td", {}, e.label || ""),
      h("td", { class: "details" }, h("div", {}, describeChange(e))),
    ]);
  }

  async function refreshLog() {
    logRows = await loadActivity(client, { ...filters(), limit: PAGE_SIZE });
    logBody.replaceChildren(...(logRows.length ? logRows.map(logRow) : [h("tr", {}, h("td", { colspan: "6", class: "muted" }, "Nothing in the log for this choice."))]));
    older.style.display = logRows.length === PAGE_SIZE ? "" : "none";
    logNote.textContent = logRows.length ? `Showing the newest ${logRows.length}${logRows.length === PAGE_SIZE ? " (Load older for more)" : ""}.` : "";
  }
  const older = action("Load older", "btn-secondary btn-small", async () => {
    const more = await loadActivity(client, { ...filters(), before: logRows[logRows.length - 1].id, limit: PAGE_SIZE });
    logRows.push(...more);
    more.forEach((e) => logBody.appendChild(logRow(e)));
    older.style.display = more.length === PAGE_SIZE ? "" : "none";
    logNote.textContent = `Showing the newest ${logRows.length}.`;
  });
  [whoSel, sheetSel, actSel, daySel].forEach((s) => s.addEventListener("change", () => run(null, refreshLog)));
  const refreshBtn = action("Refresh", "btn-secondary btn-small", refreshLog);

  // ------------------------------------------------------------ whole-database tools (moved from the Account tab)
  const exportDb = action("Download a copy of all data (.db)...", "btn-secondary", async () => {
    mustBeAdmin();
    const ok = await askDialog({
      title: "Download a copy", confirmText: "Download", danger: true, fields: [],
      message: "The file is NOT encrypted - anyone who opens it can read every name and phone number. Store it carefully and delete it when done.",
    });
    if (!ok) return;
    await sync.syncNow();
    say("Collecting the 3D print files...");
    const files = await sync.fetchAllLate();
    downloadBlob(new Blob([exportDatabaseWith(files)], { type: "application/vnd.sqlite3" }), `ninja_system_export_${fileDate()}.db`);
    say("Copy downloaded. This is a snapshot of what the team has right now.");
  });

  const importDb = action("Replace ALL team data with an old ninja_system.db...", "btn-danger-outline", async () => {
    mustBeAdmin();
    const v = await askDialog({
      title: "Replace all data with an old file", confirmText: "Replace everything", danger: true,
      note: "This affects EVERYONE on the team.",
      message: "Every lead, belt, active ninja, reward and setting is replaced by the contents of the file. Download a copy first if you may want to undo it. (Each deleted row can also be brought back from the activity log.)",
      fields: [
        { id: "file", label: "ninja_system.db", type: "file", accept: ".db,.sqlite,.sqlite3", required: true },
        { id: "word", label: "Type REPLACE to confirm", type: "text", required: true },
      ],
    });
    if (!v) return;
    if (v.word.trim() !== "REPLACE") throw new Error("Type the word REPLACE (in capitals) to confirm.");
    const bytes = await readFileBytes(v.file);
    const check = describeImportable(bytes);
    if (!check.ok) throw new Error(check.reason);
    replaceFromLegacy(bytes);
    await sync.syncNow();
    if (sync.state === "error") throw new Error("Imported here, but sending it to the team failed: " + sync.lastError.message + " It will retry automatically.");
    await refreshApp();
    say("Done. The team's data now matches that file. Delete the old .db file from your computer when you're finished with it.");
  });

  root.replaceChildren(
    flash,
    card("Team members",
      h("p", { class: "muted" }, "Admins can delete leads, take Ninjas off the roster, change Settings and Drive folders, replace all data and use this page. " +
        "Regular accounts do everything else. A locked account can't see or change anything."),
      teamBox,
      h("p", { class: "muted" }, "To add someone: Supabase → Authentication → Users → Invite user (they start as a regular account). " +
        "To remove a login for good, delete it there; locking here is instant and can be undone.")),
    card("Activity log",
      h("p", { class: "muted" }, "Every add, change and delete, with who did it and when. Recorded by the shared database itself, so it can't be edited. " +
        "Press ↩ Restore to bring back something that was deleted."),
      h("div", { class: "admin-filters" }, [whoSel, sheetSel, actSel, daySel, refreshBtn]),
      h("div", { class: "admin-scroll" }, h("table", { class: "admin-table" }, [
        h("thead", {}, h("tr", {}, ["When", "Who", "What", "Sheet", "Record", "Details"].map((t) => h("th", {}, t)))),
        logBody,
      ])),
      logNote, older),
    card("Whole database",
      h("p", { class: "muted" }, "Take a copy of everything out, or replace everything with the database from the old Python version."),
      h("div", { class: "button-row" }, [exportDb, importDb]))
  );

  async function refresh() {
    if (!isAdmin()) return;
    await run(null, async () => { await refreshTeam(); await refreshLog(); });
  }
  return { refresh };
}
