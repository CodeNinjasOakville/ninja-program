// Keeps the in-browser working copy (SQLite) and the shared Supabase tables in step.
//
// How it works, in plain words:
//  * The screens and js/api/* routes still talk to the local SQLite copy exactly as before.
//  * After any change, the difference between the local copy and what the server last told us
//    is sent to the server (new rows, edited rows, deleted rows).
//  * Every ~15 seconds (and whenever the tab comes back into view) we ask the server for rows
//    changed by other people and fold them into the local copy. It first asks only for their ids and
//    times (`seen` remembers which versions we have), so nothing is downloaded twice.
//  * A 3D print's model file or a camp material's file ("late" in SYNC_TABLES) is not downloaded until someone opens it, and is
//    sent only when it is new.
//  * In a tab nobody can see (`hidden`) that stops once everything is saved; only "am I locked?" is still
//    asked. js/main.js syncs at once when the tab comes back into view.
//  * If two people edit the SAME row at the same moment, the last one saved wins for that row.
//    Different rows never conflict.
//  * Each round also asks "am I an admin, am I locked?" (my_profile in supabase/schema.sql).
//    A locked account stops syncing. A change the server refuses (e.g. a regular account deleting
//    a lead, see guard_admin_only) is undone here: the server's version is put back and
//    onRefused listeners are told why, so one refused change never blocks the others.

import { conn, takeDirty, SYNC_TABLES, tableColumns, renameRowIds, seedDefaultSettings } from "../core/db.js";
import { setProfile } from "../core/role.js";

const OVERLAP_MS = 120000;   // re-ask for the last 2 minutes each time, in case a change committed late
const PAGE = 1000;
const CHUNK = 400;
const FETCH_CHUNK = 100;     // rows asked for by id in one request (keeps the address short)
// Regular accounts may see only some of these rows (upcoming GBS; no messages or camps), and which ones changes
// without the row changing: a GBS passes, or a lead is deleted or given another date. So for them
// the whole (short) list is fetched every round and rows no longer in it are dropped here.
const LIMITED_TABLES = ["leads", "lead_messages", "camp_signups", "camp_materials"];

// The website was updated but the shared database wasn't (supabase/schema.sql not run yet):
// say exactly that instead of "not found".
export function explainSchemaError(error) {
  const text = String((error && error.message) || "");
  const missing = /could not find the table|relation .* does not exist|could not find the '.*' column|could not find the function/i.test(text) ||
    (error && (error.code === "PGRST205" || error.code === "PGRST204" || error.code === "PGRST202" || error.code === "42P01" || error.code === "42703" || error.code === "42883"));
  if (!missing) return error;
  const better = new Error(
    "The shared database needs a one-time upgrade for this version of the app. " +
    "In Supabase open SQL Editor, paste all of supabase/schema.sql and press Run, then reload this page. (" + text + ")"
  );
  better.status = error.status;
  better.code = error.code;
  return better;
}

const jsonOf = (cols, row) => JSON.stringify(cols.map((c) => (row[c] === undefined ? null : row[c])));

/** The server said no to this change (row-level security or an admin-only rule), as opposed to a network problem. */
export const isRefusal = (error) => !!error && (error.status === 403 || error.code === "42501");

export function lockedError() {
  const e = new Error("Your account has been locked by an admin, so it can't see or change the team's data. Ask an admin to unlock it.");
  e.code = "LOCKED"; e.status = 403;
  return e;
}

export class Sync {
  constructor(client, { intervalMs = 15000, debounceMs = 400, now = () => Date.now(), hidden = () => false } = {}) {
    this.client = client;
    this.intervalMs = intervalMs;
    this.debounceMs = debounceMs;
    this.now = now;
    this.hidden = hidden;       // () => true while nobody can see this tab
    this.known = {};            // table -> Map(key -> json as last agreed with the server)
    for (const t of Object.keys(SYNC_TABLES)) this.known[t] = new Map();
    this.seen = {};             // table -> Map(key -> updated_at of the version we already downloaded)
    for (const t of Object.keys(SYNC_TABLES)) this.seen[t] = new Map();
    this.since = null;          // ISO time of the newest change we have seen
    this.state = "idle";        // idle | syncing | synced | error
    this.lastError = null;
    this.lastSyncedAt = null;
    this.remoteChanges = 0;     // rows brought in from other people during the last cycle
    this._chain = Promise.resolve();
    this._timer = null;
    this._poll = null;
    this._listeners = [];
    this._remoteListeners = [];
    this._refusedListeners = [];
    this._lockedListeners = [];
    this._refusals = [];        // messages from the server for changes it refused this round
    this.profile = null;        // { email, role, locked } from the server
    this._pulledAs = null;      // the role the last completed pull was made with
    this._stopped = false;
  }

  onStatus(fn) { this._listeners.push(fn); }
  onRemoteChange(fn) { this._remoteListeners.push(fn); }
  /** fn(messages): changes the server refused this round (they have been undone here). */
  onRefused(fn) { this._refusedListeners.push(fn); }
  /** fn(): an admin locked this account; syncing has stopped. */
  onLocked(fn) { this._lockedListeners.push(fn); }
  _set(state, error = null) {
    this.state = state;
    this.lastError = error;
    if (state === "synced") this.lastSyncedAt = new Date(this.now());
    this._listeners.forEach((fn) => fn(state, error));
  }

  /** True while there may be changes that the server doesn't have yet. */
  get unsynced() { return this.state === "syncing" || this.state === "error" || !!this._timer; }

  /** True only if the local copy really differs from what the server last told us (slower than `unsynced`). */
  hasUnsentChanges() {
    if (this._timer) return true;
    return Object.keys(SYNC_TABLES).some((table) => {
      const { map } = this._snapshot(table), known = this.known[table];
      return map.size !== known.size || [...map].some(([key, e]) => known.get(key) !== e.json);
    });
  }

  /** First load: fetch everything (throws if the server can't be reached). */
  async start() {
    await this._run(true);
    seedDefaultSettings();      // brand-new shared database: add the starter dropdown lists (no-op otherwise)
    takeDirty();
    await this.syncNow();
    this._poll = setInterval(() => this._tick(), this.intervalMs);
  }

  // One regular round. Hidden with nothing left to send: only check that the account isn't locked.
  _tick() {
    if (!this.hidden() || this.unsynced) return this.syncNow();
    this._chain = this._chain.then(() => (this._stopped ? null : this._checkProfile())).catch((error) => {
      if (error.code === "LOCKED") this._lockedOut(error);   // anything else: the next full round deals with it
    });
    return this._chain;
  }

  _lockedOut(error) {
    this.stop();
    this._lockedListeners.forEach((fn) => fn(error));
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._timer); this._timer = null;
    clearInterval(this._poll); this._poll = null;
  }

  /** Something changed locally: send it soon. */
  request() {
    if (this._stopped) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => { this._timer = null; this.syncNow(); }, this.debounceMs);
  }

  /** Send and receive now. Resolves when this round is finished (never throws; see .state). */
  syncNow() {
    clearTimeout(this._timer); this._timer = null;
    this._chain = this._chain.then(() => this._run(false)).catch(() => {});
    return this._chain;
  }

  async _run(initial) {
    if (this._stopped) return;
    this._set("syncing");
    this._refusals = [];
    try {
      await this._checkProfile();
      if (!initial) await this._push();
      await this._pull();
      await this._push();
      this._set("synced");
    } catch (error) {
      const why = explainSchemaError(error);
      if (why.code === "LOCKED") this._lockedOut(why);
      this._set("error", why);
      if (initial) throw why;
    } finally {
      if (this._refusals.length) {
        const messages = [...new Set(this._refusals)];
        this._refusals = [];
        takeDirty();
        this._refusedListeners.forEach((fn) => fn(messages));
        this._remoteListeners.forEach((fn) => fn(messages.length));
      }
    }
  }

  // ------------------------------------------------------------------ who am I
  async _checkProfile() {
    const p = await this.client.rest("rpc/my_profile", { method: "POST", body: {} });
    this.profile = { email: (p && p.email) || this.client.email || "", role: p && p.role === "admin" ? "admin" : "staff", locked: !!(p && p.locked) };
    setProfile(this.profile);
    if (this.profile.locked) throw lockedError();
  }

  // ------------------------------------------------------------------ refused changes
  // Sends `part` in one request; if the server refuses it, sends the rows one at a time so only the
  // refused ones are undone (with undo(entry, error)).
  async _send(part, sendFn, undo) {
    try {
      await sendFn(part);
      return;
    } catch (error) {
      if (!isRefusal(error)) throw error;
      await this._checkProfile();        // throws if the account was just locked
      if (part.length === 1) { await undo(part[0], error); return; }
    }
    for (const one of part) await this._send([one], sendFn, undo);
  }

  _refused(error) {
    const text = String((error && error.message) || "The server refused a change.");
    this._refusals.push(/row-level security|permission denied/i.test(text) ? "Only an admin can do that." : text);
  }

  // Put the server's copy of one row back here (or remove it here if the server has none).
  async _restoreFromServer(table, key, error) {
    const { pk } = SYNC_TABLES[table];
    const cols = this._cols(table);
    const found = await this.client.rest(`${table}?select=${this._select(table)}&${pk}=eq.${encodeURIComponent(key)}`);
    const r = Array.isArray(found) ? found[0] : null;
    if (!r || r.deleted) {
      conn.run(`DELETE FROM ${table} WHERE ${pk} = ?`, [key]);
      this.known[table].delete(key);
    } else {
      conn.run(`INSERT OR REPLACE INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, cols.map((c) => (r[c] === undefined ? null : r[c])));
      this.known[table].set(key, jsonOf(cols, r));
    }
    this._refused(error);
  }

  // ------------------------------------------------------------------ local view
  // The columns kept in step (all but the "late" one).
  _cols(table) { return tableColumns(table).filter((c) => c !== SYNC_TABLES[table].late); }
  _select(table) { return SYNC_TABLES[table].late ? [...this._cols(table), "updated_at", "deleted"].join(",") : "*"; }

  _snapshot(table) {
    const { pk, late } = SYNC_TABLES[table];
    const cols = this._cols(table);
    const map = new Map();
    for (const row of conn.all(`SELECT ${[...cols, ...(late ? [late] : [])].join(",")} FROM ${table}`)) {
      // A late value waiting to be sent makes the row count as changed.
      map.set(row[pk], { row, json: jsonOf(cols, row) + (late && row[late] !== null ? " + " + late : "") });
    }
    return { cols, map };
  }

  // The server has this row's late value now: no need to keep it here (unless it was replaced meanwhile).
  _dropSentLate(table, id, value) {
    const { late, pk } = SYNC_TABLES[table];
    if (late && value !== null && value !== undefined) conn.run(`UPDATE ${table} SET ${late} = NULL WHERE ${pk} = ? AND ${late} = ?`, [id, value]);
  }

  /** The late value of one row (a print's model file, a camp material's file) from the server, or null. */
  async fetchLate(table, id) {
    const { late, pk } = SYNC_TABLES[table];
    const found = await this.client.rest(`${table}?select=${late}&${pk}=eq.${encodeURIComponent(id)}`);
    return (Array.isArray(found) && found[0] && found[0][late]) || null;
  }

  /** Every file that is not here, for a full copy of the data: [{table, pk, id, column, value}]. */
  async fetchAllLate() {
    const out = [];
    for (const [table, { pk, late }] of Object.entries(SYNC_TABLES)) {
      if (!late) continue;
      for (const { id } of conn.all(`SELECT ${pk} AS id FROM ${table} WHERE file_size > 0 AND ${late} IS NULL`)) {
        const value = await this.fetchLate(table, id);
        if (value) out.push({ table, pk, id, column: late, value });
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ sending
  async _push() {
    for (const table of Object.keys(SYNC_TABLES)) {
      if (table === "settings") await this._pushSettings();
      else if (SYNC_TABLES[table].pk === "uid") await this._pushKeyed(table);
      else await this._pushTable(table);
    }
  }

  async _pushSettings() {
    const { cols, map } = this._snapshot("settings");
    const known = this.known.settings;
    const changed = [...map.values()].filter((e) => known.get(e.row.key) !== e.json);
    for (let i = 0; i < changed.length; i += CHUNK) {
      await this._send(changed.slice(i, i + CHUNK), async (part) => {
        await this.client.rest("settings?on_conflict=key", {
          method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: part.map((e) => ({ key: e.row.key, value: e.row.value })),
        });
        part.forEach((e) => { known.set(e.row.key, e.json); this.seen.settings.delete(e.row.key); });
      }, (e, error) => this._restoreFromServer("settings", e.row.key, error));
    }
    void cols;
  }

  // Tables whose key (uid) is made in the browser: new and edited rows are both sent as an
  // "insert or update", so two people creating the same record end up with one row.
  async _pushKeyed(table) {
    const { late } = SYNC_TABLES[table];
    const { cols, map } = this._snapshot(table);
    const known = this.known[table];
    const changed = [...map.values()].filter((e) => known.get(e.row.uid) !== e.json);
    const deletes = [...known.keys()].filter((uid) => !map.has(uid));
    // A row with a new file goes on its own. The others leave the late column out, so the server keeps
    // the file it has (every row in one request must have the same columns).
    const hasLate = (e) => !!late && e.row[late] !== null;
    const plain = changed.filter((e) => !hasLate(e)), parts = changed.filter(hasLate).map((e) => [e]);
    for (let i = 0; i < plain.length; i += CHUNK) parts.push(plain.slice(i, i + CHUNK));
    const bodyOf = (e) => {
      const row = { ...e.row, deleted: false };
      if (late && !hasLate(e)) delete row[late];
      return row;
    };
    for (const batch of parts) {
      await this._send(batch, async (part) => {
        await this.client.rest(`${table}?on_conflict=uid`, {
          method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: part.map(bodyOf),
        });
        // Look at the server's version again next time: it may have kept some of its own values.
        part.forEach((e) => {
          known.set(e.row.uid, jsonOf(cols, e.row));
          this.seen[table].delete(e.row.uid);
          if (hasLate(e)) { this._dropSentLate(table, e.row.uid, e.row[late]); takeDirty(); }
        });
      }, (e, error) => this._restoreFromServer(table, e.row.uid, error));
    }
    for (let i = 0; i < deletes.length; i += CHUNK) {
      await this._send(deletes.slice(i, i + CHUNK), async (part) => {
        await this.client.rest(`${table}?uid=in.(${part.map(encodeURIComponent).join(",")})`, {
          method: "PATCH", headers: { Prefer: "return=minimal" }, body: { deleted: true },
        });
        part.forEach((uid) => { known.delete(uid); this.seen[table].delete(uid); });   // still there? then fetch it again
      }, (uid, error) => this._restoreFromServer(table, uid, error));
    }
  }

  async _pushTable(table) {
    const { late } = SYNC_TABLES[table];
    const { cols, map } = this._snapshot(table);
    const known = this.known[table];
    const inserts = [], updates = [], deletes = [];
    for (const [id, e] of map) {
      if (!known.has(id)) inserts.push(e);
      else if (known.get(id) !== e.json) updates.push(e);
    }
    for (const id of known.keys()) if (!map.has(id)) deletes.push(id);

    for (let i = 0; i < inserts.length; i += CHUNK) {
      await this._send(inserts.slice(i, i + CHUNK), async (part) => {
        const sent = await this.client.rest(`${table}?select=id`, {
          method: "POST", headers: { Prefer: "return=representation" },
          body: part.map((e) => { const { id, ...rest } = e.row; return rest; }),
        });
        if (!Array.isArray(sent) || sent.length !== part.length) throw new Error("The server's reply to a save didn't make sense.");
        const pairs = part.map((e, n) => [e.row.id, sent[n].id]);
        renameRowIds(table, pairs);
        part.forEach((e, n) => {
          const row = { ...e.row, id: sent[n].id };
          known.set(sent[n].id, jsonOf(cols, row));
          this._dropSentLate(table, row.id, row[late]);
        });
        takeDirty();
      }, async (e, error) => {
        // A new row the server won't take: it only ever existed here, so it goes.
        conn.run(`DELETE FROM ${table} WHERE id = ?`, [e.row.id]);
        this._refused(error);
      });
    }
    for (const e of updates) {
      await this._send([e], async () => {
        const { id, ...rest } = e.row;
        if (late && rest[late] === null) delete rest[late];      // unchanged: leave the server's alone
        await this.client.rest(`${table}?id=eq.${id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: rest });
        known.set(id, jsonOf(cols, e.row));
        this.seen[table].delete(id);
        if (late && late in rest) { this._dropSentLate(table, id, rest[late]); takeDirty(); }
      }, (x, error) => this._restoreFromServer(table, x.row.id, error));
    }
    for (let i = 0; i < deletes.length; i += CHUNK) {
      await this._send(deletes.slice(i, i + CHUNK), async (part) => {
        await this.client.rest(`${table}?id=in.(${part.join(",")})`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: { deleted: true } });
        part.forEach((id) => { known.delete(id); this.seen[table].delete(id); });
      }, (id, error) => this._restoreFromServer(table, id, error));
    }
  }

  // ------------------------------------------------------------------ receiving
  // { listed: every row that matches (at least its key + updated_at), rows: the ones we don't have yet, in full }
  async _fetchAll(table, whole = false) {
    const { pk } = SYNC_TABLES[table];
    const select = this._select(table), seen = this.seen[table];
    const filter = this.since && !whole
      ? `&updated_at=gte.${encodeURIComponent(this.since)}`
      : (table === "settings" ? "" : "&deleted=eq.false");
    const listed = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await this.client.rest(`${table}?select=${this.since ? pk + ",updated_at" : select}&order=updated_at.asc,${pk}.asc&limit=${PAGE}&offset=${offset}${filter}`);
      listed.push(...page);
      if (page.length < PAGE) break;
    }
    if (!this.since) return { listed, rows: listed };
    const wanted = listed.filter((r) => seen.get(r[pk]) !== r.updated_at).map((r) => r[pk]);
    const rows = [];
    for (let i = 0; i < wanted.length; i += FETCH_CHUNK) {
      rows.push(...await this.client.rest(`${table}?select=${select}&${pk}=in.(${wanted.slice(i, i + FETCH_CHUNK).map(encodeURIComponent).join(",")})`));
    }
    return { listed, rows };
  }

  async _pull() {
    const fetched = {};
    const role = this.profile ? this.profile.role : "admin";
    // Someone just made an admin needs the leads they couldn't see before, too.
    const whole = role !== "admin" || (this._pulledAs && this._pulledAs !== role) ? LIMITED_TABLES : [];
    const firstTime = !this.since;
    for (const table of Object.keys(SYNC_TABLES)) fetched[table] = await this._fetchAll(table, whole.includes(table));
    // From here on there are no awaits: nothing can change underneath us while we merge.
    let newest = 0, changes = 0;
    for (const table of Object.keys(SYNC_TABLES)) {
      const { listed, rows } = fetched[table], { pk } = SYNC_TABLES[table];
      if (whole.includes(table)) changes += this._dropUnseen(table, listed);
      changes += this._merge(table, rows);
      for (const r of rows) this.seen[table].set(r[pk], r.updated_at);
      if (whole.includes(table) && !firstTime) continue;   // old rows: they say nothing about "newest change"
      for (const r of listed) newest = Math.max(newest, Date.parse(r.updated_at) || 0);
    }
    if (newest) this.since = new Date(Math.max(newest - OVERLAP_MS, 0)).toISOString();
    else if (!this.since) this.since = new Date(this.now() - OVERLAP_MS).toISOString();
    this._pulledAs = role;
    takeDirty();
    this.remoteChanges = changes;
    if (changes) this._remoteListeners.forEach((fn) => fn(changes));
  }

  // Removes the rows the server used to show this person but no longer does.
  _dropUnseen(table, rows) {
    const { pk } = SYNC_TABLES[table];
    const seen = new Set(rows.map((r) => r[pk]));
    let gone = 0;
    for (const key of [...this.known[table].keys()]) {
      if (seen.has(key)) continue;
      conn.run(`DELETE FROM ${table} WHERE ${pk} = ?`, [key]);
      this.known[table].delete(key);
      this.seen[table].delete(key);
      gone++;
    }
    return gone;
  }

  _merge(table, rows) {
    if (!rows.length) return 0;
    const { pk } = SYNC_TABLES[table];
    const known = this.known[table];
    let { cols, map } = this._snapshot(table);

    // A row made here but not yet saved may be using an id the server has since handed to someone else.
    if (pk === "id") {
      const taken = new Set(rows.filter((r) => !r.deleted).map((r) => r.id));
      const clash = [...map.keys()].filter((id) => !known.has(id) && taken.has(id));
      if (clash.length) {
        let next = Math.max(0, ...map.keys(), ...rows.map((r) => r.id)) + 1;
        renameRowIds(table, clash.map((id) => [id, next++]));
        ({ cols, map } = this._snapshot(table));
      }
    }

    let changes = 0;
    const put = conn;
    for (const r of rows) {
      const key = r[pk];
      const local = map.get(key);
      if (r.deleted) {
        known.delete(key);
        if (local) { put.run(`DELETE FROM ${table} WHERE ${pk} = ?`, [key]); changes++; }
        continue;
      }
      const incoming = jsonOf(cols, r);
      if (!local && known.has(key)) continue;                                    // deleted here, not yet sent: stays deleted
      if (local && local.json === incoming) { known.set(key, incoming); continue; }
      if (local && known.has(key) && known.get(key) !== local.json) continue;   // edited here, not yet sent: ours wins
      put.run(`INSERT OR REPLACE INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, cols.map((c) => (r[c] === undefined ? null : r[c])));
      known.set(key, incoming);
      changes++;
    }
    return changes;
  }
}
