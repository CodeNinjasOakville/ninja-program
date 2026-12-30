// A small in-memory imitation of Supabase (login + the table API) for tests.
// It enforces the same things the real one does that the app relies on: you must be signed in,
// ids are handed out by the server, updated_at is set by the server, filters/paging work.
// It also copies the admin rules from supabase/schema.sql: roles + locked accounts (profiles,
// my_profile, team_members, set_member), what regular accounts may see and change (the policies on leads / lead_messages, guard_admin_only)
// and the activity log. `roles` = { email: "admin" | "staff" }; anyone not listed is an admin, so
// tests that aren't about roles can do everything.
import { parseGbsDate } from "../js/lib/gbs_sort.js";
import { todayISO } from "../js/lib/util.js";

export function createMockSupabase({ users = { "a@example.com": "passw0rd-long-1", "b@example.com": "passw0rd-long-2" }, tokenSeconds = 3600, roles = {} } = {}) {
  const URL_ = "https://mock.supabase.co";
  const tables = { families: [], ninjas: [], leads: [], belt_entries: [], receipts: [], active_ninjas: [], jr_notes: [], jr_skills: [], print_queue: [], lead_messages: [], camp_signups: [], camp_materials: [], settings: [] };
  // Tables keyed by a uid the browser makes (insert-or-update), like the real ones in schema.sql.
  const KEYED = new Set(["families", "ninjas", "camp_signups", "camp_materials"]);
  const identity = { leads: 0, belt_entries: 0, receipts: 0, active_ninjas: 0, jr_notes: 0, jr_skills: 0, print_queue: 0, lead_messages: 0 };
  const defaults = {
    camp_signups: {}, camp_materials: { day: null, notes: null, link: null, file_name: null, file_type: null, file_size: null, file_data: null },
    families: { name: null, email: null, phone: null }, ninjas: { belt: "", family_uid: null, notes: null, parent_link_sent: null },
    leads: { ninja_uid: null, entry_number: null, parent_name: null, phone_number: null, email: null, age: null, gbs_type: null, staff_name: null, coding_experience: null, comments: null, gbs_date: null, gbs_time: null, post_gbs_follow_up: null, gbs_completed: null, lead_date: null },
    belt_entries: { old_belt: null, new_belt: null, ninja_uid: null }, receipts: { details: null, entry_type: null, ninja_uid: null }, active_ninjas: { day: null, time_slot: null, is_ai: 0, notes: null, belt: "", is_jr: 0, ninja_uid: null }, jr_notes: { author: null, ninja_uid: null }, jr_skills: { author: null, ninja_uid: null }, print_queue: { ninja_uid: null, description: null, model_link: null, file_name: null, file_type: null, file_size: null, file_data: null, printed_date: null, given_date: null, sale_price: null, sale_date: null, sold_to: null, sold_to_uid: null }, lead_messages: { received: null, body: null, reply_link: null, status: "new", original: null, email_message_id: null }, settings: {},
  };
  const notNull = { families: ["uid"], ninjas: ["uid", "name"], leads: ["ninja_name"], belt_entries: ["name"], receipts: ["date", "name", "reward_type", "amount"], active_ninjas: ["name"], jr_notes: ["name", "note"], jr_skills: ["name", "skill", "status"], print_queue: ["name", "promised_date"], lead_messages: ["from_name"], camp_signups: ["uid", "camp", "name"], camp_materials: ["uid", "camp", "name"], settings: ["key", "value"] };
  const tokens = new Map();     // access token -> { email, expires }
  const refresh = new Map();    // refresh token -> email
  const stats = { requests: 0, restCalls: 0, failNext: 0, log: [] };
  let clock = Date.parse("2026-10-09T12:00:00Z"), n = 0;
  const tick = () => new Date((clock += 1000)).toISOString();
  const api = { tables, stats, users, url: URL_, advance(ms) { clock += ms; }, expireAllAccessTokens() { tokens.clear(); } };

  // ---- roles, locked accounts, activity log (see supabase/schema.sql)
  const profiles = {};          // email -> { user_id, email, role, locked }
  const activity = [];          // the activity_log table
  let logId = 0;
  const profileOf = (email) => (profiles[email] ??= { user_id: "u-" + email, email, role: roles[email] || "admin", locked: false });
  Object.keys(users).forEach(profileOf);
  api.profiles = profiles;
  api.activity = activity;
  api.setRole = (email, role) => { profileOf(email).role = role; };
  api.setLocked = (email, locked) => { profileOf(email).locked = locked; };
  const isAdminEmail = (email) => { const p = profileOf(email); return p.role === "admin" && !p.locked; };
  const refuse = (message) => respond(403, { code: "42501", message });
  const DEFAULT_KEYS = ["gbs_types", "coding_experience_options", "follow_up_options", "gbs_completed_options", "belt_options", "jr_skills", "schedule_days"];
  const SKIP = new Set(["updated_at", "created_at", "deleted", "id", "file_data"]);
  function log(email, table, before, after) {
    const act = !before ? "added" : after.deleted && !before.deleted ? "deleted" : !after.deleted && before.deleted ? "restored" : "changed";
    const changes = {};
    for (const k of Object.keys(after)) {
      if (SKIP.has(k)) continue;
      if (act === "changed") { if (JSON.stringify(after[k]) !== JSON.stringify(before[k])) changes[k] = [before[k] ?? null, after[k] ?? null]; }
      else if (after[k] !== null && after[k] !== undefined && after[k] !== "") changes[k] = after[k];
    }
    if (act === "changed" && !Object.keys(changes).length) return;
    activity.push({ id: ++logId, at: new Date(clock).toISOString(), user_id: profileOf(email).user_id, who: email, table_name: table,
      row_key: String(after.id ?? after.uid ?? after.key), action: act, label: after.name ?? after.ninja_name ?? after.from_name ?? after.key ?? "", changes });
  }
  // guard_admin_only for settings: a regular account may only save belt_name_links, or a starter list on an empty database.
  function settingsRefusal(email, item, exists) {
    if (isAdminEmail(email) || item.key === "belt_name_links" || (!exists && DEFAULT_KEYS.includes(item.key))) return null;
    return `Only an admin can change the settings (${item.key}).`;
  }
  // What a regular account can read: upcoming GBS that aren't new inquiries; no messages.
  const staffSees = (t, r) => (t === "lead_messages" || t.startsWith("camp_") ? false : t !== "leads" ? true
    : !r.deleted && (r.inquiry_status || "") !== "new" && parseGbsDate(r.gbs_date, todayISO()) >= todayISO());
  // guard_admin_only for one row a regular account sends; exists = the row saved now (or undefined).
  function staffRefusal(t, item, exists) {
    if (t === "families") return "Only an admin can change parent details.";
    if (t !== "ninjas" && t !== "active_ninjas") return null;
    const name = item.name ?? (exists && exists.name);
    if (!exists) return `Only an admin can add Ninjas or classes (${name}).`;
    return item.deleted === true && !exists.deleted ? `Only an admin can take a Ninja off the roster (${name}).` : null;
  }
  // ...and of an allowed change to the schedule, only the belt is kept.
  // For a 3D print everything but its sale price is kept (guard_print_sale).
  const withoutSale = ({ sale_price, sale_date, ...rest }) => rest;
  const staffPart = (t, item) => (t === "print_queue" ? withoutSale(item) : t !== "ninjas" && t !== "active_ninjas" ? item : "belt" in item ? { belt: item.belt } : {});

  function rpc(name, who, body) {
    const me = profileOf(who.email);
    if (name === "my_profile") return respond(200, { email: me.email, role: me.role, locked: me.locked });
    if (name === "team_members") {
      if (!isAdminEmail(who.email)) return refuse("Only an admin can see the team list.");
      return respond(200, Object.values(profiles).sort((a, b) => a.email.localeCompare(b.email)).map((p) => ({
        user_id: p.user_id, email: p.email, role: p.role, locked: p.locked, last_sign_in: null,
        last_activity: activity.filter((l) => l.who === p.email).map((l) => l.at).pop() || null, is_me: p.email === who.email,
      })));
    }
    if (name === "set_member") {
      if (!isAdminEmail(who.email)) return refuse("Only an admin can change team members.");
      const target = Object.values(profiles).find((p) => p.user_id === body.target);
      if (!target) return respond(400, { code: "P0001", message: "That team member was not found." });
      if (target === me && (body.new_role !== "admin" || body.new_locked)) return respond(400, { code: "P0001", message: "You can't lock yourself or take away your own admin rights. Ask another admin." });
      const changes = {};
      if (target.role !== body.new_role) changes.role = [target.role, body.new_role];
      if (target.locked !== !!body.new_locked) changes.locked = [target.locked, !!body.new_locked];
      target.role = body.new_role; target.locked = !!body.new_locked;
      if (Object.keys(changes).length) activity.push({ id: ++logId, at: new Date(clock).toISOString(), user_id: me.user_id, who: me.email, table_name: "profiles", row_key: target.user_id, action: "changed", label: target.email, changes });
      return respond(204);
    }
    return respond(404, { code: "PGRST202", message: `Could not find the function public.${name}` });
  }

  const respond = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (body === undefined ? "" : JSON.stringify(body)) });
  const issue = (email) => {
    const access = "acc" + ++n, ref = "ref" + n;
    tokens.set(access, { email }); refresh.set(ref, email);
    return { access_token: access, refresh_token: ref, expires_in: tokenSeconds, user: { email } };
  };

  function parseFilters(params) {
    const out = [];
    for (const [k, v] of params) {
      if (["select", "order", "limit", "offset", "on_conflict"].includes(k)) continue;
      const dot = v.indexOf("."); const op = v.slice(0, dot), val = v.slice(dot + 1);
      out.push({ k, op, val });
    }
    return out;
  }
  const matches = (row, f) => {
    const x = row[f.k];
    if (f.op === "eq") return String(x) === f.val || (f.val === "false" && x === false) || (f.val === "true" && x === true);
    if (f.op === "gte") return String(x) >= f.val;
    if (f.op === "lt") return String(x) < f.val || (typeof x === "number" && x < Number(f.val));
    if (f.op === "in") return f.val.replace(/^\(|\)$/g, "").split(",").includes(String(x));
    throw new Error("mock: unsupported filter " + f.op);
  };

  api.invite = (email) => { users[email] ??= null; const t = issue(email); return `#access_token=${t.access_token}&refresh_token=${t.refresh_token}&expires_in=3600&type=invite`; };
  api.fetch = async (url, init = {}) => {
    stats.requests++;
    if (stats.failNext > 0) { stats.failNext--; throw new TypeError("network down"); }
    const u = new URL(url);
    const method = init.method || "GET";
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init.body ? JSON.parse(init.body) : undefined;
    const p = u.pathname;
    stats.log.push(`${method} ${p}${u.search}`.slice(0, 160));

    if (p === "/auth/v1/token") {
      const grant = u.searchParams.get("grant_type");
      if (grant === "password") {
        if (users[body.email] && users[body.email] === body.password) return respond(200, issue(body.email));
        return respond(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" });
      }
      const email = refresh.get(body.refresh_token);
      if (!email) return respond(400, { error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
      return respond(200, { ...issue(email), refresh_token: body.refresh_token });
    }
    const bearer = (headers.authorization || "").replace(/^Bearer /, "");
    const who = tokens.get(bearer);
    if (p === "/auth/v1/user") {
      if (!who) return respond(401, { msg: "invalid JWT" });
      if (method === "PUT") { users[who.email] = body.password; return respond(200, { email: who.email }); }
      return respond(200, { email: who.email });
    }
    if (p === "/auth/v1/logout") return respond(204);
    if (p === "/auth/v1/recover") { (api.recoverRequests ||= []).push(body.email); return respond(200, {}); }

    const fn = p.match(/^\/rest\/v1\/rpc\/(\w+)$/);
    if (fn) { if (!who) return respond(401, { code: "PGRST301", message: "JWT expired" }); stats.restCalls++; return rpc(fn[1], who, body || {}); }
    const m = p.match(/^\/rest\/v1\/(\w+)$/);
    if (m && m[1] === "activity_log") {
      if (!who) return respond(401, { code: "PGRST301", message: "JWT expired" });
      if (method !== "GET") return refuse("permission denied for table activity_log");
      let res = isAdminEmail(who.email) ? activity.filter((r) => parseFilters(u.searchParams).every((f) => matches(r, f))) : [];
      res = [...res].sort((a, b) => b.id - a.id);
      return respond(200, res.slice(0, Number(u.searchParams.get("limit") || 1000)).map((r) => ({ ...r })));
    }
    if (!m || !tables[m[1]]) return respond(404, { message: "not found" });
    if (!who) return respond(401, { code: "PGRST301", message: "JWT expired" });
    stats.restCalls++;
    // Locked account (is_member() is false): sees nothing, can add nothing, changes reach no rows.
    if (profileOf(who.email).locked) {
      if (method === "GET") return respond(200, []);
      if (method === "POST") return refuse(`new row violates row-level security policy for table "${m[1]}"`);
      return respond(204);
    }
    const t = m[1], rows = tables[t], pk = t === "settings" ? "key" : KEYED.has(t) ? "uid" : "id";
    const prefer = headers.prefer || "";

    const staff = !isAdminEmail(who.email);

    if (method === "GET") {
      let res = rows.filter((r) => (!staff || staffSees(t, r)) && parseFilters(u.searchParams).every((f) => matches(r, f)));
      const order = (u.searchParams.get("order") || "").split(",").filter(Boolean);
      res.sort((a, b) => { for (const o of order) { const [c, dir] = o.split("."); const s = dir === "desc" ? -1 : 1; if (a[c] < b[c]) return -s; if (a[c] > b[c]) return s; } return 0; });
      const off = Number(u.searchParams.get("offset") || 0), lim = Math.min(Number(u.searchParams.get("limit") || 1000), 1000);
      const sel = u.searchParams.get("select") || "*";
      return respond(200, res.slice(off, off + lim).map((r) => (sel === "*" ? { ...r } : Object.fromEntries(sel.split(",").map((c) => [c, r[c]])))));
    }
    if (method === "POST") {
      const list = Array.isArray(body) ? body : [body];
      const out = [];
      if (t === "settings") {
        for (const item of list) {
          const why = settingsRefusal(who.email, item, rows.some((r) => r.key === item.key));
          if (why) return refuse(why);        // the whole request fails, like one SQL statement
        }
      }
      if (staff) {
        if (t === "leads" || t === "lead_messages" || t.startsWith("camp_")) return refuse(`new row violates row-level security policy for table "${t}"`);
        for (const item of list) {
          const why = staffRefusal(t, item, KEYED.has(t) ? rows.find((r) => r.uid === item.uid) : undefined);
          if (why) return refuse(why);
        }
      }
      const before = new Map(rows.map((r) => [r[pk], { ...r }]));
      for (const item of list) {
        for (const c of notNull[t]) if (item[c] === undefined || item[c] === null) return respond(400, { code: "23502", message: `null value in column "${c}"` });
        if (KEYED.has(t)) {
          const ex = rows.find((r) => r.uid === item.uid);
          if (ex) { if (!prefer.includes("merge-duplicates")) return respond(409, { code: "23505", message: "duplicate key" }); Object.assign(ex, staff ? staffPart(t, item) : item, { updated_at: tick() }); out.push(ex); continue; }
          const row = { ...defaults[t], ...item, created_at: item.created_at ?? "2026-10-09 12:00:00", updated_at: tick(), deleted: item.deleted ?? false };
          rows.push(row); out.push(row);
        } else if (t === "settings") {
          const ex = rows.find((r) => r.key === item.key);
          if (ex) { if (!prefer.includes("merge-duplicates")) return respond(409, { code: "23505", message: "duplicate key" }); Object.assign(ex, item, { updated_at: tick() }); out.push(ex); continue; }
          const row = { ...item, updated_at: tick() }; rows.push(row); out.push(row);
        } else {
          const row = { ...defaults[t], ...item, id: ++identity[t], created_at: item.created_at ?? "2026-10-09 12:00:00", updated_at: tick(), deleted: false };
          delete row.id_; rows.push(row); out.push(row);
        }
      }
      for (const r of out) log(who.email, t, before.get(r[pk]), r);
      return respond(prefer.includes("return=representation") ? 201 : 201, prefer.includes("return=representation") ? out.map((r) => ({ id: r.id })) : undefined);
    }
    if (method === "PATCH") {
      const filters = parseFilters(u.searchParams);
      if (!filters.length) return respond(400, { message: "PATCH needs a filter" });
      const hit = rows.filter((r) => filters.every((f) => matches(r, f)));
      const before = hit.map((r) => ({ ...r }));
      if (staff) {
        if (t === "leads" || t === "lead_messages" || t.startsWith("camp_")) return respond(204); // row level security: no rows to change
        for (const r of hit) { const why = staffRefusal(t, body, r); if (why) return refuse(why); }
      }
      for (const r of hit) Object.assign(r, staff ? staffPart(t, body) : body, { updated_at: tick() });
      hit.forEach((r, i) => log(who.email, t, before[i], r));
      return respond(204);
    }
    return respond(405, { message: "method not allowed (this mock has no DELETE, like the real grants)" });
  };
  return api;
}
