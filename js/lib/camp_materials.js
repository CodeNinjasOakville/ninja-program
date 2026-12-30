// Camp materials: the files, links and notes needed to run a camp (lesson plans, handouts, slides,
// supply lists). Rules only, no database; routes are in js/api/camps.js.
//
// A material belongs to a camp by the camp's name ("3D Printing"), not to one week, so it shows on
// every session of that camp and is still there next time it runs.
//
// A file is kept inside its own row, like a 3D print's model (js/lib/print_queue.js), and is only
// downloaded when someone opens it. Bigger files go in Google Drive, with a link here.

import { nameKey } from "./belt_match.js";
import { base64Size, cleanFileName, cleanLink, sizeText } from "./print_queue.js";
import { ApiError } from "./util.js";

export const MAX_MATERIAL_BYTES = 5 * 1024 * 1024;
export const MAX_DAYS = 10;

const oneLine = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);

/** Checks and tidies what was typed -> the columns to save (the file ones only when it changes). */
export function cleanMaterial(body, existing = null) {
  const camp = oneLine(body.camp, 200);
  if (!camp) throw new ApiError("Say which camp this is for.");
  const link = cleanLink(body.link);
  if (link === null) throw new ApiError("That link doesn't look like a web address (it should start with https://).");
  const day = oneLine(body.day, 3);
  if (day && !(/^\d+$/.test(day) && +day >= 1 && +day <= MAX_DAYS)) throw new ApiError(`The day must be from 1 to ${MAX_DAYS}, or the whole camp.`);
  const notes = String(body.notes == null ? "" : body.notes).trim().slice(0, 5000);
  const row = { camp, name: oneLine(body.name, 200), day: day && String(+day), notes, link };

  if (body.file && body.file.name) {
    const data = String(body.file.data || "").replace(/\s+/g, "");
    if (!data) throw new ApiError("That file is empty.");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new ApiError("That file could not be read. Try choosing it again.");
    const size = base64Size(data);
    if (size > MAX_MATERIAL_BYTES) throw new ApiError(tooBigText(size));
    Object.assign(row, { file_name: cleanFileName(body.file.name), file_type: oneLine(body.file.type, 100), file_size: size, file_data: data });
  } else if (body.remove_file) {
    Object.assign(row, { file_name: "", file_type: "", file_size: 0, file_data: "" });
  }
  const fileName = "file_name" in row ? row.file_name : (existing && existing.file_size && existing.file_name) || "";
  if (!link && !notes && !fileName) throw new ApiError("Add a file, a link or some notes.");
  if (!row.name) row.name = fileName ? fileName.replace(/\.[^.]+$/, "") : link ? new URL(link).hostname.replace(/^www\./, "") : "Notes";
  return row;
}

export const tooBigText = (size) => `That file is ${sizeText(size)}. Files up to ${sizeText(MAX_MATERIAL_BYTES)} can be kept here; ` +
  "for a bigger one, put it in Google Drive and paste the link instead.";

/** Whole-camp materials first, then day by day; by title inside each. */
const materialOrder = (a, b) => (+a.day || 0) - (+b.day || 0) || a.name.localeCompare(b.name, undefined, { numeric: true });

export const sameCamp = (a, b) => nameKey(a) === nameKey(b);
export const materialsFor = (camp, rows) => rows.filter((m) => sameCamp(m.camp, camp)).sort(materialOrder);

/**
 * One entry per camp name, A to Z: { camp, scheduled, materials }. Camps with sign-ups are listed even
 * with no materials yet; scheduled is false for materials whose camp has no sign-ups here.
 */
export function groupMaterials(rows, campNames) {
  const groups = new Map();
  const add = (camp, scheduled) => {
    if (!groups.has(nameKey(camp))) groups.set(nameKey(camp), { camp, scheduled, materials: materialsFor(camp, rows) });
  };
  campNames.forEach((camp) => add(camp, true));
  rows.forEach((m) => add(m.camp, false));
  return [...groups.values()].sort((a, b) => a.camp.localeCompare(b.camp));
}
