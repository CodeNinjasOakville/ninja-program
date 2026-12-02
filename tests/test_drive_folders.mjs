// Drive folders page: shared Google Drive links for staff (js/api/drive.js).
import { check, finish } from "./helpers.mjs";
import { openDatabase, closeDatabase } from "../js/core/db.js";
import { handleRequest } from "../js/api/index.js";
import { isGoogleLink } from "../js/api/drive.js";

const call = (method, url, body) => handleRequest(method, url, body);
const fails = async (fn) => { try { await fn(); return ""; } catch (e) { return e.message || String(e); } };

openDatabase(null);

check("Google Drive / Docs / Forms links accepted",
  ["https://drive.google.com/drive/folders/1AbC", "https://docs.google.com/document/d/x/edit", "https://forms.gle/abc"].every(isGoogleLink));
check("other links refused", !["http://drive.google.com/drive/folders/1AbC", "https://evil.example.com/drive.google.com",
  "https://drive.google.com.evil.example/x", "javascript:alert(1)", "drive.google.com/x", ""].some(isGoogleLink));

check("no folders to start with", JSON.stringify(await call("GET", "/api/drive-folders")) === "[]");
check("starter settings unchanged (no drive_folders key until one is added)", !("drive_folders" in await call("GET", "/api/settings")));

const saved = await call("PUT", "/api/drive-folders", { folders: [
  { name: "  Gold belt submissions ", url: "https://drive.google.com/drive/folders/1Gold", note: "Upload the finished game" },
  { name: "Sensei game submissions", url: "https://drive.google.com/drive/folders/1Sensei" },
] });
check("saved and tidied", saved.length === 2 && saved[0].name === "Gold belt submissions" && saved[1].note === "", saved);
const back = await call("GET", "/api/drive-folders");
check("read back in the same order", back.map((f) => f.name).join("|") === "Gold belt submissions|Sensei game submissions", back);

check("a folder with no name is refused", /needs a name/.test(await fails(() => call("PUT", "/api/drive-folders", { folders: [{ name: "", url: "https://drive.google.com/x" }] }))));
check("a non-Drive link is refused", /Google Drive link/.test(await fails(() => call("PUT", "/api/drive-folders", { folders: [{ name: "X", url: "https://example.com" }] }))));
check("a refused save changes nothing", (await call("GET", "/api/drive-folders")).length === 2);

await call("PUT", "/api/drive-folders", { folders: [back[1]] });
check("removing one keeps the rest", (await call("GET", "/api/drive-folders")).map((f) => f.name).join() === "Sensei game submissions");

closeDatabase();
finish("Drive folders");
