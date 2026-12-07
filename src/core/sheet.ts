/**
 * Reading a person's spreadsheet for a batch import, checking every row of it,
 * and writing the problems back into a copy of their own file.
 *
 * The import used to stop at the first bad row. Someone with a thousand rows
 * and five mistakes then fixed one, imported again, was told about the next,
 * and so on: sixteen failed imports on 2026-12-06 look like exactly that. Now
 * every row is checked in one pass, the person is told how many have
 * problems, and can save a copy of the file with one more column saying what
 * is wrong on each row, numbered as their spreadsheet numbers it.
 *
 * Nothing here decides for the person: a row with a problem is never changed
 * or dropped silently. They choose to fix the file or import only the rows
 * that are fine.
 */
import Papa from "papaparse";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { encode } from "./barcode";
import { catalog, rowFrom, type Design, type Row } from "./model";
import { tagFailure } from "./failure";

/** Text encodings offered when a file is not UTF-8. Labels are names people recognise. */
export const ENCODINGS = [
  { id: "utf-8", label: "UTF-8" },
  { id: "gb18030", label: "简体中文 (GBK / GB18030)" },
  { id: "big5", label: "繁體中文 (Big5)" },
  { id: "shift_jis", label: "日本語 (Shift_JIS)" },
  { id: "euc-kr", label: "한국어 (EUC-KR)" },
  { id: "windows-1252", label: "Western (Windows-1252)" },
  { id: "windows-1251", label: "Кириллица (Windows-1251)" },
  { id: "utf-16le", label: "UTF-16" },
] as const;

/**
 * The bytes of a text file as text. A byte-order mark settles it; otherwise
 * UTF-8 if the bytes are valid UTF-8, which almost never happens by accident;
 * otherwise the system's legacy encoding, since that is what Excel used to
 * save "CSV" on that machine (GBK on Chinese Windows). Strict decoding cannot
 * tell GBK from Shift_JIS apart, so the system language picks, and the import
 * dialog shows the choice and lets the person change it.
 */
export function decodeText(bytes: Uint8Array, locale = "", forced = ""): { text: string; encoding: string } {
  if (forced) return { text: new TextDecoder(forced).decode(bytes).replace(/^﻿/, ""), encoding: forced };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, ""), encoding: "utf-8" };
  } catch {
    // Not UTF-8: fall through to the local legacy encodings.
  }
  const tag = locale.toLowerCase();
  const local = /^zh[-_](tw|hk|mo|hant)/.test(tag) ? "big5" : tag.startsWith("zh") ? "gb18030" : tag.startsWith("ja") ? "shift_jis"
    : tag.startsWith("ko") ? "euc-kr" : /^(ru|uk|be|bg|sr|mk)/.test(tag) ? "windows-1251" : "";
  // With no local double-byte encoding, GBK only when the bytes look like it:
  // Chinese comes in runs of two or more high bytes, while Western text has
  // one accented letter at a time ("Crème" would decode as GBK too).
  let high = 0, paired = 0;
  for (let i = 0; i < bytes.length; ) {
    let j = i;
    while (j < bytes.length && bytes[j] >= 0x80) j++;
    if (j > i) {
      high += j - i;
      if (j - i >= 2) paired += j - i;
      i = j;
    } else i++;
  }
  const cjk = high > 0 && paired >= high * 0.8;
  for (const encoding of [local, cjk ? "gb18030" : "", "windows-1252"].filter(Boolean))
    try {
      return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes), encoding };
    } catch {
      // Try the next.
    }
  return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
}

/**
 * A table as its spreadsheet holds it. `records[i]` is spreadsheet row i + 1,
 * empty rows included, so row numbers in messages match what the person sees.
 */
export type Records = { records: string[][]; delimiter: string };

/** Every record of a CSV or TSV text, empty lines kept, so a record's index is its row in Excel. */
export function parseRecords(text: string, delimiter?: string): Records {
  if (text.length > 20_000_000) throw tagFailure(Error("Import limit is 20 MB."), "table");
  const result = Papa.parse<string[]>(text.replace(/^﻿/, ""), { skipEmptyLines: false, delimiter: delimiter || undefined });
  const errors = result.errors.filter((e) => e.code !== "UndetectableDelimiter");
  if (errors.length) throw tagFailure(Error(`CSV: ${errors[0].message} (row ${(errors[0].row ?? 0) + 1})`), "table");
  const records = result.data;
  // A file ending in a line break has an empty last record that Excel does not show.
  while (records.length && blank(records[records.length - 1])) records.pop();
  return { records, delimiter: result.meta.delimiter || "," };
}

const blank = (cells: string[]) => cells.every((c) => !c || !c.trim());

/** The rows with something in them, and the spreadsheet row number of each. */
export function filled(records: string[][]) {
  const rows: string[][] = [], lines: number[] = [];
  records.forEach((cells, i) => {
    if (!blank(cells)) {
      rows.push(cells);
      lines.push(i + 1);
    }
  });
  if (rows.length > 10001) throw tagFailure(Error("Import at most 10,000 rows at a time."), "table");
  return { rows, lines };
}

// ---- .xlsx ---------------------------------------------------------------

const decodeXml = (text: string) =>
  text
    .replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (all, name: string) => {
      const n = name.toLowerCase();
      if (n === "lt") return "<";
      if (n === "gt") return ">";
      if (n === "amp") return "&";
      if (n === "quot") return '"';
      if (n === "apos") return "'";
      const code = n[1] === "x" ? parseInt(n.slice(2), 16) : parseInt(n.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    })
    // Excel writes characters XML cannot hold, such as a carriage return, as _x000D_.
    .replace(/_x([0-9a-f]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
const encodeXml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)
    // XML 1.0 cannot carry other control characters at all.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
const attribute = (attributes: string, name: string) =>
  attributes.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`))?.[1] ??
  attributes.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*'([^']*)'`))?.[1];
/** The text of a string item: its runs joined, without the phonetic guides Japanese files carry. */
const textOf = (xml: string) =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)]
    .map((m) => decodeXml(m[1] ?? ""))
    .join("");

/** "A" → 1, "AB" → 28. */
export const columnNumber = (letters: string) => [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
/** 1 → "A", 28 → "AB". */
export const columnLetters = (n: number) => {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** Each <row> of a worksheet with its number: its r attribute, or one more than the row before. */
function eachRow(sheet: string, visit: (number: number, attributes: string, body: string | null) => string | void) {
  let previous = 0;
  return sheet.replace(/<row\b([^>]*?)(\/>|>([\s\S]*?)<\/row>)/g, (all, attributes: string, _end: string, body: string | undefined) => {
    const number = Number(attribute(attributes, "r")) || previous + 1;
    previous = number;
    const replaced = visit(number, attributes, body ?? null);
    return typeof replaced === "string" ? replaced : all;
  });
}

export type Book = Records & { sheetPath: string; sheetName: string };

/** The workbook's first visible worksheet. */
function firstSheet(files: Record<string, Uint8Array>) {
  const workbook = files["xl/workbook.xml"];
  if (!workbook) throw tagFailure(Error("This file is not an Excel workbook (.xlsx). Save it from Excel as .xlsx or CSV."), "table");
  const sheets = [...strFromU8(workbook).matchAll(/<sheet\b([^>]*)\/?>/g)].map((m) => m[1]);
  const sheet = sheets.find((a) => !/state\s*=\s*"(hidden|veryHidden)"/.test(a)) ?? sheets[0];
  if (!sheet) throw tagFailure(Error("The workbook has no worksheet."), "table");
  const id = attribute(sheet, "r:id") ?? attribute(sheet, "relationships:id");
  const rels = files["xl/_rels/workbook.xml.rels"] ? strFromU8(files["xl/_rels/workbook.xml.rels"]) : "";
  const rel = [...rels.matchAll(/<Relationship\b([^>]*)\/?>/g)].map((m) => m[1]).find((a) => attribute(a, "Id") === id);
  const target = rel && attribute(rel, "Target");
  if (!target) throw tagFailure(Error("The workbook has no worksheet."), "table");
  const sheetPath = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
  if (!files[sheetPath]) throw tagFailure(Error("The workbook has no worksheet."), "table");
  return { sheetPath, sheetName: decodeXml(attribute(sheet, "name") ?? "") };
}

/**
 * The first worksheet of an .xlsx file, as text cells. A number is kept as
 * Excel stored it, so a long code Excel already turned into 1.23E+19 shows up
 * as that and is reported, instead of being quietly printed with wrong digits.
 */
export function readBook(bytes: Uint8Array): Book {
  if (bytes.length > 20_000_000) throw tagFailure(Error("Import limit is 20 MB."), "table");
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw tagFailure(Error("This file is not an Excel workbook (.xlsx). Save it from Excel as .xlsx or CSV."), "table");
  }
  const { sheetPath, sheetName } = firstSheet(files);
  const shared = files["xl/sharedStrings.xml"]
    ? [...strFromU8(files["xl/sharedStrings.xml"]).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)].map((m) => textOf(m[1] ?? ""))
    : [];
  const records: string[][] = [];
  eachRow(strFromU8(files[sheetPath]), (number, _attributes, body) => {
    const cells: string[] = [];
    let column = 0;
    for (const m of (body ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = m[1], inner = m[2] ?? "";
      const ref = attribute(attrs, "r");
      column = ref ? columnNumber(ref.replace(/\d+$/, "")) : column + 1;
      const type = attribute(attrs, "t") ?? "n";
      const value = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)?.[1];
      let text = "";
      if (type === "s") text = shared[Number(value)] ?? "";
      else if (type === "inlineStr") text = textOf(inner.match(/<is\b[^>]*>([\s\S]*?)<\/is>/)?.[1] ?? "");
      else if (type === "b") text = value === "1" ? "TRUE" : value === "0" ? "FALSE" : "";
      else text = decodeXml(value ?? "");
      if (column > 16384) continue;
      while (cells.length < column - 1) cells.push("");
      cells[column - 1] = text;
    }
    while (records.length < number - 1) records.push([]);
    records[number - 1] = cells;
  });
  while (records.length && blank(records[records.length - 1])) records.pop();
  return { records: records.map((r) => (r.length ? r : [""])), delimiter: ",", sheetPath, sheetName };
}

// ---- checking ------------------------------------------------------------

export type Mapping = {
  data: number;
  name: number;
  quantity: number;
  type: number;
  captionAbove: number;
  captionBelow: number;
};
export type Field = keyof Mapping;
/** One thing wrong with one row: where, and why, in English for the translator. */
export type Problem = { line: number; field: Field; message: string };
export type Check = { rows: Row[]; problems: Problem[]; checked: number; bad: number };

/**
 * Copies as a whole number from 1 to 10,000. Accepts "1,000", "1 000" and
 * "2.0", the ways a spreadsheet shows numbers; an empty cell is a problem to
 * report, not a 1 to assume.
 */
export function copies(cell: string | undefined): number | string {
  const raw = (cell ?? "").trim();
  if (!raw) return "Copies is empty.";
  const plain = /^\d{1,3}([,   ]\d{3})+$/.test(raw) ? raw.replace(/[,   ]/g, "") : raw;
  const q = Number(plain);
  if (!Number.isInteger(q) || q < 1 || q > 10000) return "Copies must be a whole number from 1 to 10,000.";
  return q;
}

/** A number Excel showed in scientific notation, which is all a CSV keeps of it. */
const scientific = /^[+-]?\d+(?:\.\d+)?E\+?\d+$/i;

/**
 * Every problem in one row, all at once. The barcode data is checked by
 * actually making the barcode, with the row's own format and captions, so
 * what passes here prints.
 */
export function checkRow(cells: string[], line: number, mapping: Mapping, design: Design): { row?: Row; problems: Problem[] } {
  const problems: Problem[] = [];
  const at = (field: Field) => (mapping[field] >= 0 ? cells[mapping[field]] ?? "" : "");
  const data = at("data"), typeCell = at("type").trim();
  const type = typeCell || design.type;
  if (typeCell && !catalog.some((t) => t.id === typeCell)) problems.push({ line, field: "type", message: "Unknown barcode format." });
  if (!data.trim()) problems.push({ line, field: "data", message: "Barcode data is empty." });
  else if (scientific.test(data.trim()))
    problems.push({ line, field: "data", message: "Excel turned this number into scientific notation and dropped digits. In Excel, format the column as Text and enter the numbers again." });
  else if (!problems.length)
    try {
      encode({ ...design, type, data, name: at("name"), captionAbove: at("captionAbove") || design.captionAbove, captionBelow: at("captionBelow") || design.captionBelow });
    } catch (e) {
      problems.push({ line, field: "data", message: e instanceof Error ? e.message : String(e) });
    }
  const q = mapping.quantity >= 0 ? copies(cells[mapping.quantity]) : 1;
  if (typeof q === "string") problems.push({ line, field: "quantity", message: q });
  if (problems.length) return { problems };
  const row = rowFrom(data, at("name"), q as number, typeCell);
  return { row: { ...row, captionAbove: at("captionAbove"), captionBelow: at("captionBelow") }, problems };
}

/**
 * All rows, a slice at a time so a window with ten thousand rows stays
 * responsive: making a barcode takes about a millisecond.
 */
export async function checkRows(
  table: { rows: string[][]; lines: number[] },
  mapping: Mapping,
  header: boolean,
  design: Design,
  progress?: (done: number, total: number) => void,
): Promise<Check> {
  const start = header ? 1 : 0, total = table.rows.length - start;
  const rows: Row[] = [], problems: Problem[] = [];
  let bad = 0;
  for (let i = start; i < table.rows.length; i++) {
    const result = checkRow(table.rows[i], table.lines[i], mapping, design);
    if (result.row) rows.push(result.row);
    else {
      bad++;
      problems.push(...result.problems);
    }
    if ((i - start) % 250 === 249) {
      progress?.(i - start + 1, total);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return { rows, problems, checked: total, bad };
}

// ---- writing the problems back ------------------------------------------

/** Each problem row's text for the new column, keyed by spreadsheet row. */
function notes(problems: Problem[], say: (problem: Problem) => string) {
  const byLine = new Map<number, string[]>();
  for (const p of problems) byLine.set(p.line, [...(byLine.get(p.line) ?? []), say(p)]);
  return new Map([...byLine].map(([line, texts]) => [line, texts.join("; ")]));
}

/**
 * The CSV or TSV again, every row as it was, with one more column. UTF-8 with
 * a byte-order mark, so Excel opens it with the right characters whatever the
 * original encoding was.
 */
export function recordsWithProblems(source: Records, problems: Problem[], say: (problem: Problem) => string, heading: string, headerLine: number | null) {
  const byLine = notes(problems, say);
  const width = Math.max(1, ...source.records.map((r) => r.length));
  const records = source.records.map((cells, i) => {
    const line = i + 1;
    const note = line === headerLine ? heading : byLine.get(line) ?? "";
    if (!note) return cells;
    return [...cells, ...Array(width - cells.length).fill(""), note];
  });
  return "﻿" + Papa.unparse(records, { delimiter: source.delimiter, newline: "\r\n" });
}

/**
 * The same workbook with one more column on its first sheet: everything else
 * in the file, other sheets, styles and formulas, is left byte for byte.
 */
export function bookWithProblems(bytes: Uint8Array, problems: Problem[], say: (problem: Problem) => string, heading: string, headerLine: number | null) {
  const files = unzipSync(bytes);
  const { sheetPath } = firstSheet(files);
  let sheet = strFromU8(files[sheetPath]);
  const byLine = notes(problems, say);
  if (headerLine !== null) byLine.set(headerLine, heading);
  // The new column goes after the last one used anywhere on the sheet.
  let last = 0;
  eachRow(sheet, (_number, _attributes, body) => {
    let column = 0;
    for (const m of (body ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g)) {
      const ref = attribute(m[1], "r");
      column = ref ? columnNumber(ref.replace(/\d+$/, "")) : column + 1;
      last = Math.max(last, column);
    }
  });
  const target = Math.min(16384, last + 1), letters = columnLetters(target);
  const cell = (line: number, text: string) => `<c r="${letters}${line}" t="inlineStr"><is><t xml:space="preserve">${encodeXml(text)}</t></is></c>`;
  // spans is only a hint of which columns a row uses; dropped rather than left wrong.
  const open = (attributes: string) => `<row${attributes.replace(/\s+spans\s*=\s*"[^"]*"/, "")}>`;
  sheet = eachRow(sheet, (number, attributes, body) => {
    const text = byLine.get(number);
    if (text === undefined) return;
    const trimmed = attributes.replace(/\s*\/$/, "");
    return `${open(trimmed)}${body ?? ""}${cell(number, text)}</row>`;
  });
  sheet = sheet.replace(/<dimension\b([^>]*?)ref="([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?"/, (all, before: string, a: string, r1: string, b?: string, r2?: string) => {
    const end = Math.max(columnNumber(b ?? a), target);
    return `<dimension${before}ref="${a}${r1}:${columnLetters(end)}${r2 ?? r1}"`;
  });
  // Wide enough to read, unless the sheet already sets widths that reach this column.
  const width = `<col min="${target}" max="${target}" width="60" customWidth="1"/>`;
  const cols = sheet.match(/<cols>([\s\S]*?)<\/cols>/);
  if (!cols) sheet = sheet.replace(/<sheetData\b/, `<cols>${width}</cols><sheetData`);
  else if (![...cols[1].matchAll(/<col\b([^>]*)\/?>/g)].some((m) => Number(attribute(m[1], "max")) >= target))
    sheet = sheet.replace("</cols>", width + "</cols>");
  files[sheetPath] = strToU8(sheet);
  return zipSync(files, { level: 6 });
}
