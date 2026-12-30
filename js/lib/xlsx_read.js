// Reads the cells of an Excel .xlsx file, with nothing to install: an .xlsx is a zip of XML files,
// and the browser can unzip by itself (DecompressionStream). Only values are read - no styles,
// so a date typed as a real Excel date comes back as its day number (46384 = 2026-12-28).

const NOT_EXCEL = "That Excel file could not be read. Open it in Excel, choose Save As > Excel Workbook (.xlsx), and try again.";
const MAX_PART = 30 * 1024 * 1024; // a schedule is far smaller; stops a damaged file filling the memory

/** True for a zip file, which is what every .xlsx is. */
export function looksLikeXlsx(bytes) {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;
}

/** True for the old Excel format (.xls), or a password-protected workbook. */
export function looksLikeOldExcel(bytes) {
  return bytes.length > 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
}

async function inflate(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_PART) { reader.cancel().catch(() => {}); throw new Error("too big"); }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

// name -> a function that unzips that file and returns its text
function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("no zip directory");
  const entries = new Map();
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("bad zip directory");
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, async () => {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + size);
      return new TextDecoder().decode(method === 0 ? data : await inflate(data));
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
  hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ENTITIES[name] ?? all);
const attr = (tag, name) => { const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag); return m ? decode(m[1]) : ""; };
// The text of every <t> (phonetic hints for Japanese names are not part of the text).
const textOf = (xml) => [...xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, "")
  .matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => decode(m[1])).join("");

function columnOf(ref) {
  let n = 0;
  for (const ch of ref.replace(/[^A-Z]/gi, "").toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

function sheetRows(xml, strings) {
  const rows = [];
  for (const r of xml.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const row = [];
    let next = 0;
    for (const c of (r[2] || "").matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const ref = attr(c[1], "r"), type = attr(c[1], "t"), inside = c[2] || "";
      const column = ref ? columnOf(ref) : next;
      next = column + 1;
      if (column < 0 || column > 500) continue;
      const v = /<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inside);
      let value = type === "inlineStr" ? textOf(inside) : v ? decode(v[1]) : "";
      if (type === "s" && value !== "") value = strings[Number(value)] ?? "";
      if (type === "e") value = "";                                             // #N/A and friends
      if (!type && /e/i.test(value) && isFinite(Number(value))) value = String(Number(value)); // 4.168286481E9
      while (row.length < column) row.push("");
      row[column] = value;
    }
    const index = Number(attr(r[1], "r")) - 1;
    while (index > rows.length && rows.length < 5000) rows.push([]);
    rows.push(row);
  }
  return rows;
}

/** The sheets of an .xlsx, in order: [{ name, rows: [[text, ...], ...] }]. Hidden sheets are left out. */
export async function readXlsx(bytes) {
  try {
    const zip = zipEntries(bytes);
    const read = async (name) => (zip.has(name) ? await zip.get(name)() : "");
    const strings = [...(await read("xl/sharedStrings.xml")).matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map((m) => textOf(m[1] || ""));
    const targets = {};
    for (const m of (await read("xl/_rels/workbook.xml.rels")).matchAll(/<(?:\w+:)?Relationship\s([^>]*)>/g)) targets[attr(m[1], "Id")] = attr(m[1], "Target");
    const sheets = [];
    for (const m of (await read("xl/workbook.xml")).matchAll(/<(?:\w+:)?sheet\s([^>]*)>/g)) {
      if (/hidden/i.test(attr(m[1], "state"))) continue;
      const target = targets[attr(m[1], "r:id")] || "";
      const path = target.startsWith("/") ? target.slice(1) : "xl/" + target;
      if (zip.has(path)) sheets.push({ name: attr(m[1], "name"), rows: sheetRows(await read(path), strings) });
    }
    if (!sheets.length) throw new Error("no sheets");
    return sheets;
  } catch (_) {
    throw new Error(NOT_EXCEL);
  }
}
