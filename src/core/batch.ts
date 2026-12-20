import Papa from "papaparse";
import {
  catalog,
  rowFrom,
  numberIn,
  type Row,
  type Project,
  validateLayout,
  xml,
} from "./model";
import { encode } from "./barcode";
import type { Design } from "./model";
import { tagFailure } from "./failure";
export function parseTable(text: string, delimiter?: string) {
  if (text.length > 20_000_000)
    throw tagFailure(Error("Import limit is 20 MB."), "table");
  const result = Papa.parse<string[]>(text.replace(/^\uFEFF/, ""), {
    skipEmptyLines: "greedy",
    delimiter: delimiter || undefined,
  });
  const errors = result.errors.filter(
    (e) => e.code !== "UndetectableDelimiter",
  );
  if (errors.length)
    throw tagFailure(
      Error(`CSV: ${errors[0].message} (row ${(errors[0].row ?? 0) + 1})`),
      "table",
    );
  if (result.data.length > 10001)
    throw tagFailure(Error("Import at most 10,000 rows at a time."), "table");
  return result.data;
}
export function mapRows(
  table: string[][],
  mapping: {
    data: number;
    name: number;
    quantity: number;
    type: number;
    captionAbove: number;
    captionBelow: number;
  },
  header = true,
): Row[] {
  return table.slice(header ? 1 : 0).map((cells, i) => {
    const data = cells[mapping.data] ?? "";
    const q = mapping.quantity >= 0 ? Number(cells[mapping.quantity]) : 1;
    if (!Number.isInteger(q) || q < 1 || q > 10000)
      throw tagFailure(
        Error(`Row ${i + 1}: quantity must be an integer from 1 to 10,000.`),
        "quantity",
      );
    return {
      ...rowFrom(data, cells[mapping.name] ?? "", q, cells[mapping.type] ?? ""),
      captionAbove: cells[mapping.captionAbove] ?? "",
      captionBelow: cells[mapping.captionBelow] ?? "",
    };
  });
}
/**
 * Whether the first row looks like column names while "first row contains
 * column names" is off. Importing it would make a label out of "SKU", or fail
 * outright on a quantity of "Qty" — likely behind many of the failed imports.
 * Only a hint: the person decides, since a first row of words can be real data.
 *
 * With a copies column the test is direct: the first row's cell there is not a
 * number while a later row's is. Without one, the first row has no digit in
 * any cell while most later values in the data column do.
 */
export function headerLooksMissing(
  table: string[][],
  mapping: { data: number; quantity: number },
  header: boolean,
): boolean {
  if (header || table.length < 2) return false;
  const [first, ...rest] = table;
  const later = rest.slice(0, 200);
  if (mapping.quantity >= 0) {
    const isNumber = (cell = "") =>
      cell.trim() !== "" && Number.isFinite(Number(cell));
    const cell = first[mapping.quantity] ?? "";
    return (
      cell.trim() !== "" &&
      !isNumber(cell) &&
      later.some((cells) => isNumber(cells[mapping.quantity]))
    );
  }
  if (first.some((cell) => /\d/.test(cell))) return false;
  const digits = later.filter((cells) => /\d/.test(cells[mapping.data] ?? ""));
  return digits.length * 2 > later.length;
}
/**
 * A column of same-length digits is almost always a retail code, and the
 * importer has no way to know what the project is set to: it will happily
 * render thirteen EAN digits as Code 128, which scans as the right number
 * under the wrong symbology. Offer the match rather than silently accepting
 * it — never refuse the import, since printing digits as Code 128 is a real
 * thing to want.
 *
 * Only formats that declare a digit count are considered, so declaring one in
 * the catalog is enough to widen this. A length two formats could both claim
 * is left alone instead of guessed at, except that a complete code carrying
 * its own check digit outranks one that is missing it.
 */
export function suggestType(
  values: readonly string[],
  current: string,
  types: readonly { id: string; digits?: number }[],
): { id: string; length: number } | null {
  const present = values.map((v) => (v ?? "").trim()).filter(Boolean);
  if (!present.length || present.some((v) => !/^[0-9]+$/.test(v))) return null;
  const length = present[0].length;
  if (present.some((v) => v.length !== length)) return null;
  const fixed = types.filter((t) => t.digits);
  const complete = fixed.filter((t) => t.digits === length);
  const candidates = complete.length
    ? complete
    : fixed.filter((t) => t.digits === length + 1);
  if (candidates.length !== 1 || candidates[0].id === current) return null;
  return { id: candidates[0].id, length };
}
export function sequence(
  start: string,
  count: number,
  step: string,
  prefix: string,
  suffix: string,
  pad: number,
  random = false,
) {
  if (!/^-?\d+$/.test(start) || !/^-?\d+$/.test(step))
    throw Error("Start and step must be whole numbers.");
  numberIn(count, 1, 10000, "Count");
  numberIn(pad, 0, 40, "Padding");
  if (!Number.isInteger(count) || !Number.isInteger(pad))
    throw Error("Count and padding must be whole numbers.");
  const first = BigInt(start),
    delta = BigInt(step);
  if (delta === 0n) throw Error("Step cannot be zero.");
  let values = Array.from(
    { length: count },
    (_, i) => first + BigInt(i) * delta,
  );
  if (random)
    for (let i = values.length - 1; i > 0; i--) {
      const n = crypto.getRandomValues(new Uint32Array(1))[0];
      const j = n % (i + 1);
      [values[i], values[j]] = [values[j], values[i]];
    }
  return values.map((v) =>
    rowFrom(
      prefix +
        (v < 0 ? "-" : "") +
        (v < 0 ? -v : v).toString().padStart(pad, "0") +
        suffix,
    ),
  );
}
export const rowsToCSV = (rows: Row[]) =>
  Papa.unparse(
    rows.map((r) => ({
      data: r.data,
      name: r.name,
      quantity: r.quantity,
      type: r.type,
      captionAbove: r.captionAbove,
      captionBelow: r.captionBelow,
    })),
    { escapeFormulae: true },
  );
/** A label whose caption had to be made smaller, or still did not fit and was cut short. */
export type CaptionNote = { page: number; name: string; size: number; from: number; cut: boolean };
/** The smallest caption size worth printing: below it the letters no longer come out readable. */
export const CAPTION_MIN = 6;
/**
 * The barcode drawn to fit its label. Only the captions give way: first a smaller size, half a
 * point at a time, down to 6 pt; then, still too tall, fewer lines, the last ending in "…".
 * The barcode itself keeps its size, and one too large for the label is an error as before.
 */
function fitLabel(design: Design, width: number, height: number) {
  const fits = (s: { widthMm: number; heightMm: number }) => s.widthMm <= width && s.heightMm <= height;
  // Captions run across the label, not just the barcode: turned a quarter, that is its height.
  const room = design.rotation % 180 ? height : width;
  if (!fits(encode({ ...design, captionAbove: "", captionBelow: "" }))) return null;
  let symbol = encode(design, { room });
  if (fits(symbol)) return { symbol, size: design.textSize, cut: false };
  const least = Math.min(design.textSize, CAPTION_MIN);
  let size = design.textSize;
  while (size - 0.5 >= least - 1e-9) {
    size -= 0.5;
    symbol = encode(design, { size, room });
    if (fits(symbol)) return { symbol, size, cut: false };
  }
  let [above, below] = symbol.captionLines;
  while (above + below > 0) {
    if (above >= below) above--;
    else below--;
    symbol = encode(design, { size, room, lines: [above, below] });
    if (fits(symbol)) break;
  }
  return { symbol, size, cut: true };
}
const mm = (n: number) => String(Math.round(n * 10) / 10);
/**
 * Why a barcode does not fit, in numbers, naming the setting to change. The
 * label keeps 1 mm clear on every side. Turned a quarter, the bars run the
 * other way, so Bar height sets the width; a 2D code has no Bar height at all.
 */
function tooLarge(design: Design, name: string, width: number, height: number) {
  const { widthMm, heightMm } = encode(design);
  const wide = widthMm > width - 2,
    tall = heightMm > height - 2;
  const twoD = catalog.find((t) => t.id === design.type)?.twoDimensional;
  const turned = design.rotation % 180 !== 0;
  const n = `“${name}”`;
  if (wide && tall)
    return `${n} is ${mm(widthMm)} × ${mm(heightMm)} mm, but a ${mm(width)} × ${mm(height)} mm label has room for ${mm(width - 2)} × ${mm(height - 2)} mm. ` +
      (twoD ? "Lower Module width, or choose a larger label." : "Lower Module width and Bar height, or choose a larger label.");
  const across = wide;
  const field = twoD || across !== turned ? "Module width" : "Bar height";
  return across
    ? `${n} is ${mm(widthMm)} mm wide, but a ${mm(width)} mm wide label has room for ${mm(width - 2)} mm. Lower ${field} to make the barcode narrower, or set a larger Label width.`
    : `${n} is ${mm(heightMm)} mm tall, but a ${mm(height)} mm tall label has room for ${mm(height - 2)} mm. Lower ${field} to make the barcode shorter, or set a larger Label height.`;
}
export function labelPages(p: Project) {
  return labelSheets(p).pages;
}
export function labelSheets(p: Project) {
  const l = validateLayout(p.layout);
  const rows = p.rows.length ? p.rows : [rowFrom(p.design.data, p.design.name)];
  const total = rows.reduce((n, r) => n + r.quantity, 0);
  if (total > 10000)
    throw Error("Print or export at most 10,000 labels at a time.");
  const per = l.columns * l.rows;
  const pages: string[][] = [];
  const notes: CaptionNote[] = [];
  let slot = l.start;
  for (const row of rows) {
    if (
      !Number.isInteger(row.quantity) ||
      row.quantity < 1 ||
      row.quantity > 10000
    )
      throw Error("Copies must be an integer from 1 to 10,000.");
    const fitted = fitLabel(
      {
        ...p.design,
        data: row.data,
        name: row.name,
        type: row.type || p.design.type,
        captionAbove: row.captionAbove || p.design.captionAbove,
        captionBelow: row.captionBelow || p.design.captionBelow,
      },
      l.width - 2,
      l.height - 2,
    );
    if (!fitted)
      throw Error(
        tooLarge(
          {
            ...p.design,
            data: row.data,
            name: row.name,
            type: row.type || p.design.type,
            captionAbove: "",
            captionBelow: "",
          },
          row.name || row.data.slice(0, 30),
          l.width,
          l.height,
        ),
      );
    const { symbol, size, cut } = fitted;
    const state = cut ? "cut" : size < p.design.textSize ? "smaller" : "";
    if (state)
      notes.push({ page: Math.floor(slot / per), name: row.name || row.data.slice(0, 30), size, from: p.design.textSize, cut });
    for (let q = 0; q < row.quantity; q++, slot++) {
      const page = Math.floor(slot / per),
        index = slot % per;
      const x =
          l.order === "rows" ? index % l.columns : Math.floor(index / l.rows),
        y = l.order === "rows" ? Math.floor(index / l.columns) : index % l.rows;
      pages[page] ??= [];
      pages[page].push(
        `<div class="label"${state ? ` data-caption="${state}"` : ""} style="left:${l.marginX + x * (l.width + l.gapX)}mm;top:${l.marginY + y * (l.height + l.gapY)}mm;width:${l.width}mm;height:${l.height}mm">${symbol.svg}</div>`,
      );
    }
  }
  return {
    pages: pages.map(
      (items) =>
        `<section class="sheet" style="width:${l.paperWidth}mm;height:${l.paperHeight}mm">${items.join("")}</section>`,
    ),
    notes,
  };
}
export function labelDocument(p: Project) {
  const pages = labelPages(p);
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>${xml(p.name)}</title><style>@page{size:${p.layout.paperWidth}mm ${p.layout.paperHeight}mm;margin:0}*{box-sizing:border-box}html,body{margin:0}.sheet{position:relative;break-after:page;background:white;overflow:hidden}.sheet:last-child{break-after:auto}.label{position:absolute;display:flex;align-items:center;justify-content:center;overflow:hidden}.label svg{flex:none}svg text{font-family:Arial,sans-serif}</style></head><body>${pages.join("")}</body></html>`;
}
