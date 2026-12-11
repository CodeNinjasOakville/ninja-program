// Saves help/Ninja-Program-Guide.pdf from help/guide.md. Run it after changing the guide:
//   npm run guide:pdf
// The guide's fingerprint goes into the PDF's properties; `npm test` (tests/test_help_guide.mjs)
// fails when the saved PDF no longer matches the guide, so the copy in the project can't go stale.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { buildGuidePdf } from "../js/help/guide_pdf.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const GUIDE_MD = path.join(ROOT, "help", "guide.md");
export const GUIDE_PDF = path.join(ROOT, "help", "Ninja-Program-Guide.pdf");

/** Same on Windows and Linux checkouts (line endings don't count). */
export function guideFingerprint(markdown) {
  return crypto.createHash("sha256").update(String(markdown).replace(/\r\n?/g, "\n")).digest("hex").slice(0, 16);
}
export const subjectFor = (markdown) => `How to use the Ninja Program (guide ${guideFingerprint(markdown)})`;

export async function writeGuidePdf() {
  const PDFLib = createRequire(import.meta.url)(path.join(ROOT, "vendor/pdf-lib.min.js"));
  const markdown = fs.readFileSync(GUIDE_MD, "utf8");
  const bytes = await buildGuidePdf(markdown, { PDFLib, subject: subjectFor(markdown) });
  fs.writeFileSync(GUIDE_PDF, bytes);
  return bytes.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const size = await writeGuidePdf();
  console.log(`Saved ${path.relative(ROOT, GUIDE_PDF)} (${Math.round(size / 1024)} KB)`);
}
