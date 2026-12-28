import { conn } from "../core/db.js";
import { route } from "./router.js";
import { ApiError } from "../lib/util.js";
import { requireAdmin } from "../core/role.js";
import { SALE_DAYS_SETTING, wholeNumber } from "../lib/print_queue.js";
import { cleanTemplates, missedTextFrom, templatesFrom, TEMPLATES_SETTING } from "../lib/parent_email.js";

route("GET", "/api/settings", () => {
  const out = {};
  for (const row of conn.all("SELECT key, value FROM settings")) out[row.key] = JSON.parse(row.value);
  return out;
});

route("PUT", "/api/settings/:key", ({ params, body }) => {
  requireAdmin("change the Settings lists");
  if (!Array.isArray(body.values)) throw new ApiError("values must be a list of strings");
  const values = body.values.map((v) => String(v).trim()).filter(Boolean);
  if (params.key === SALE_DAYS_SETTING && (values.length !== 1 || wholeNumber(values[0], 1, 365) === null)) {
    throw new ApiError("Days before a printed 3D print can be sold must be a whole number from 1 to 365.");
  }
  conn.run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [params.key, JSON.stringify(values)]
  );
  return { ok: true, values };
});

// The message templates in the Email parents window (Settings -> Message templates). Admins only;
// the shared database refuses settings changes from regular accounts too (guard_admin_only).
route("GET", "/api/message-templates", () => {
  const row = conn.get("SELECT value FROM settings WHERE key = ?", [TEMPLATES_SETTING]);
  const saved = row ? JSON.parse(row.value) : null;
  return { templates: templatesFrom(saved), missed_text: missedTextFrom(saved), saved: !!row };
});

route("PUT", "/api/message-templates", ({ body }) => {
  requireAdmin("change the message templates");
  let templates;
  try {
    templates = cleanTemplates(body && body.templates);
  } catch (error) {
    throw new ApiError(error.message);
  }
  const missed_text = String((body && body.missed_text) || "").trim().slice(0, 1000);
  const value = { templates, missed_text };
  conn.run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [TEMPLATES_SETTING, JSON.stringify(value)]
  );
  return { templates: templatesFrom(value), missed_text: missedTextFrom(value), saved: true };
});
