// Google Drive folders staff use (gold belt submissions, sensei game submissions, ...).
// Kept as one list in the settings table (key "drive_folders"), so it syncs to every
// device like the other settings; nothing is stored until someone adds a folder.
import { conn, getSetting } from "../core/db.js";
import { route } from "./router.js";
import { ApiError } from "../lib/util.js";
import { requireAdmin } from "../core/role.js";

const KEY = "drive_folders";

/** True for a link to Google Drive / Docs / Forms over https. */
export function isGoogleLink(url) {
  let u;
  try { u = new URL(String(url || "").trim()); } catch (_) { return false; }
  const host = u.hostname.toLowerCase();
  return u.protocol === "https:" && (host === "drive.google.com" || host === "docs.google.com" ||
    host === "forms.google.com" || host === "forms.gle" || host === "photos.google.com" || host === "sites.google.com");
}

/** Checks and tidies the list; throws ApiError with a message staff can act on. */
export function cleanFolders(list) {
  if (!Array.isArray(list)) throw new ApiError("folders must be a list");
  return list.map((f, i) => {
    const name = String((f && f.name) || "").trim().slice(0, 100);
    const url = String((f && f.url) || "").trim();
    const note = String((f && f.note) || "").trim().slice(0, 300);
    if (!name) throw new ApiError(`Folder ${i + 1} needs a name.`);
    if (!isGoogleLink(url)) throw new ApiError(`"${name}": paste the folder's Google Drive link (it starts with https://drive.google.com/).`);
    return { name, url: url.slice(0, 2000), note };
  });
}

route("GET", "/api/drive-folders", () => getSetting(KEY, []));

route("PUT", "/api/drive-folders", ({ body }) => {
  requireAdmin("add, change or remove Drive folders");
  const folders = cleanFolders(body && body.folders);
  conn.run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [KEY, JSON.stringify(folders)]
  );
  return folders;
});
