// A label laid out freely: barcodes, text, pictures and simple shapes, each in
// its own box on a sheet measured in millimetres. Everything here is plain data
// in and an SVG string out, so the same code draws the editor's preview, the
// exported files and the printed pages.
import { encode } from "../core/barcode";
import { catalog, defaultDesign, xml } from "../core/model";

export const SCHEMA = "barcodemate-design-1";
export const DPIS = [203, 300, 600] as const;
export type Dpi = (typeof DPIS)[number];
/**
 * Label printers are sold as 203, 300 and 600 dpi, but their heads are built in
 * whole dots per millimetre: 8, 12 and 24. Sizing bars by the trade name would
 * leave them a percent or so off the real dots, and uneven on paper.
 */
export const dotsPerMm = (dpi: Dpi): number => (dpi === 203 ? 8 : dpi === 600 ? 24 : 12);
/** The resolution to draw at so that one pixel is one dot of the head. */
export const printDpi = (dpi: Dpi): number => dotsPerMm(dpi) * 25.4;
export type Rotation = 0 | 90 | 180 | 270;
export type Align = "left" | "center" | "right";

/** The box is where the element sits on the label, after any rotation. */
interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: Rotation;
}
export interface BarcodeElement extends Box {
  kind: "barcode";
  type: string;
  data: string;
  showText: boolean;
  /**
   * The blank margin kept around the code, in modules: on each side of a linear
   * code, all round a matrix one. Absent means what the format calls for.
   */
  quiet?: number;
}
export interface TextElement extends Box {
  kind: "text";
  text: string;
  /** Points, as in every other text size in the app. */
  size: number;
  bold: boolean;
  align: Align;
  color: string;
}
/** How a picture becomes black and white dots: a thermal head prints black or nothing. */
export type Tone = "dither" | "threshold" | "original";
export const TONES: Tone[] = ["dither", "threshold", "original"];
export const CUT = { low: 1, high: 254, usual: 128 };
export interface ImageElement extends Box {
  kind: "image";
  src: string;
  /** Left out, a picture is dithered. "original" keeps its colours, for office printers. */
  tone?: Tone;
  /** For "threshold": anything darker than this (0 black, 255 white) prints black. */
  cut?: number;
}
export const toneOf = (element: ImageElement): Tone => element.tone ?? "dither";

/**
 * Pixels as black (1) or white (0) dots. Transparent parts count as white paper.
 * Dithering scatters dots so that a light colour prints as a light grey instead of vanishing.
 * Lettering and line work are left out of the scattering: anything within `reach` dots of
 * something truly dark is cut cleanly, so the soft edge of a letter stays a clean edge.
 */
export function monochrome(rgba: ArrayLike<number>, width: number, height: number, tone: "dither" | "threshold", cut = CUT.usual, reach = 2): Uint8Array {
  const grey = new Float32Array(width * height);
  for (let i = 0; i < grey.length; i++) {
    const alpha = rgba[i * 4 + 3] / 255;
    const light = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
    grey[i] = light * alpha + 255 * (1 - alpha);
  }
  const out = new Uint8Array(width * height);
  if (tone === "threshold") {
    for (let i = 0; i < grey.length; i++) out[i] = grey[i] < cut ? 1 : 0;
    return out;
  }
  // Where the dark things are, widened by `reach`: across, then down.
  const across = new Uint8Array(width * height), crisp = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    let last = -Infinity;
    for (let x = 0; x < width; x++) { if (grey[y * width + x] < 96) last = x; if (x - last <= reach) across[y * width + x] = 1; }
    last = Infinity;
    for (let x = width - 1; x >= 0; x--) { if (grey[y * width + x] < 96) last = x; if (last - x <= reach) across[y * width + x] = 1; }
  }
  for (let x = 0; x < width; x++) {
    let last = -Infinity;
    for (let y = 0; y < height; y++) { if (across[y * width + x]) last = y; if (y - last <= reach) crisp[y * width + x] = 1; }
    last = Infinity;
    for (let y = height - 1; y >= 0; y--) { if (across[y * width + x]) last = y; if (last - y <= reach) crisp[y * width + x] = 1; }
  }
  const plain = Float32Array.from(grey);
  // Floyd–Steinberg: each dot's rounding error is handed on to the neighbours not yet decided.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (crisp[i] || plain[i] >= 245) {
        // Decided on its own colour alone, and it passes nothing on: no stray dots around letters or on clean paper.
        out[i] = plain[i] < 128 ? 1 : 0;
        continue;
      }
      const was = grey[i], now = was < 128 ? 0 : 255, error = was - now;
      out[i] = now ? 0 : 1;
      if (x + 1 < width) grey[i + 1] += (error * 7) / 16;
      if (y + 1 < height) {
        if (x > 0) grey[i + width - 1] += (error * 3) / 16;
        grey[i + width] += (error * 5) / 16;
        if (x + 1 < width) grey[i + width + 1] += error / 16;
      }
    }
  }
  return out;
}
export interface ShapeElement extends Box {
  kind: "rect" | "line";
  /** Millimetres. */
  stroke: number;
  color: string;
  /**
   * A dashed outline: the length of each dash and of the space after it, in
   * millimetres. Absent on a solid line, and in layouts saved before dashes existed.
   */
  dash?: { length: number; gap: number; round: boolean };
}
export type Element =
  BarcodeElement | TextElement | ImageElement | ShapeElement;
export type Kind = Element["kind"];

export interface Label {
  schema: typeof SCHEMA;
  name: string;
  width: number;
  height: number;
  /** The printer the barcodes are sized for: bars are whole numbers of its dots. */
  dpi: Dpi;
  elements: Element[];
  /** A table to print from: one label per row, `{column}` filled in from it. */
  columns: string[];
  rows: string[][];
}

export const LIMITS = {
  side: [10, 500],
  elements: 60,
  columns: 30,
  rows: 1000,
  cell: 500,
  text: 2000,
  image: 1_500_000,
} as const;

/** A dash may be as short as a dot (with round ends it is one) and a gap must be something. */
export const DASH = { length: [0.05, 100], gap: [0.1, 100] } as const;
/** How a dashed stroke is written in SVG; nothing at all for a solid one. */
const dashes = (element: ShapeElement) =>
  element.dash ? ` stroke-dasharray="${element.dash.length} ${element.dash.gap}"${element.dash.round ? ' stroke-linecap="round"' : ""}` : "";

export const QUIET_MOST = 20;
/**
 * The blank margin a format calls for, in modules: ten beside a linear code,
 * four around a QR code, two around the other two-dimensional ones.
 */
export function standardQuiet(type: string): number {
  const entry = catalog.find((candidate) => candidate.id === type);
  return entry?.twoDimensional ? (/qr/.test(type) ? 4 : 2) : 10;
}

/**
 * Codes that are only ever square: one side sets their size. Data Matrix,
 * PDF417 and the like also come in oblong forms, which keep width and height.
 */
const SQUARE = new Set(["qrcode", "swissqrcode", "gs1qrcode", "gs1dlqrcode", "hibcqrcode", "microqrcode", "azteccode", "azteccodecompact", "aztecrune", "hibcazteccode", "hanxin", "maxicode", "datamatrix", "gs1datamatrix", "hibcdatamatrix", "gs1dldatamatrix"]);
export const squareCode = (type: string) => SQUARE.has(type);

export class DesignError extends Error {
  constructor(
    readonly code:
      | "invalid"
      | "tooManyElements"
      | "tooManyRows"
      | "tooManyColumns"
      | "imageTooLarge"
      | "imageType",
  ) {
    super(code);
  }
}

const COLOR = /^#[0-9a-f]{6}$/i;
const IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/;
const round = (value: number) => Math.round(value * 100) / 100;
const finite = (value: unknown, low: number, high: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < low || value > high)
    throw new DesignError("invalid");
  return value;
};
const string = (value: unknown, max: number): string => {
  if (typeof value !== "string" || value.length > max) throw new DesignError("invalid");
  return value;
};
const whole = (value: unknown, low: number, high: number): number => {
  if (!Number.isInteger(value)) throw new DesignError("invalid");
  return finite(value, low, high);
};
const boolean = (value: unknown): boolean => {
  if (typeof value !== "boolean") throw new DesignError("invalid");
  return value;
};

/** Checks anything read from storage, a backup file or another device, and returns a clean copy. */
export function validateLabel(value: unknown): Label {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== "object" || v.schema !== SCHEMA) throw new DesignError("invalid");
  if (!DPIS.includes(v.dpi as Dpi)) throw new DesignError("invalid");
  if (!Array.isArray(v.elements) || !Array.isArray(v.columns) || !Array.isArray(v.rows))
    throw new DesignError("invalid");
  if (v.elements.length > LIMITS.elements) throw new DesignError("tooManyElements");
  if (v.columns.length > LIMITS.columns) throw new DesignError("tooManyColumns");
  if (v.rows.length > LIMITS.rows) throw new DesignError("tooManyRows");
  const columns = v.columns.map((name) => string(name, 80));
  if (new Set(columns).size !== columns.length || columns.some((name) => !name || /[{}]/.test(name)))
    throw new DesignError("invalid");
  const rows = v.rows.map((row) => {
    if (!Array.isArray(row) || row.length !== columns.length) throw new DesignError("invalid");
    return row.map((cell) => string(cell, LIMITS.cell));
  });
  const ids = new Set<string>();
  const elements = v.elements.map((raw): Element => {
    const e = raw as Record<string, unknown> | null;
    if (!e || typeof e !== "object") throw new DesignError("invalid");
    const id = string(e.id, 24);
    if (!/^[a-z0-9]+$/.test(id) || ids.has(id)) throw new DesignError("invalid");
    ids.add(id);
    if (![0, 90, 180, 270].includes(e.rotation as number)) throw new DesignError("invalid");
    const box = {
      id,
      x: finite(e.x, -500, 1000),
      y: finite(e.y, -500, 1000),
      w: finite(e.w, 0.5, 500),
      h: finite(e.h, 0.5, 500),
      rotation: e.rotation as Rotation,
    };
    const color = () => {
      const c = string(e.color, 7);
      if (!COLOR.test(c)) throw new DesignError("invalid");
      return c.toLowerCase();
    };
    switch (e.kind) {
      case "barcode":
        if (!catalog.some((type) => type.id === e.type)) throw new DesignError("invalid");
        return {
          ...box, kind: "barcode", type: e.type as string, data: string(e.data, LIMITS.text), showText: boolean(e.showText),
          ...(e.quiet === undefined ? {} : { quiet: whole(e.quiet, 0, QUIET_MOST) }),
        };
      case "text":
        if (!["left", "center", "right"].includes(e.align as string)) throw new DesignError("invalid");
        return { ...box, kind: "text", text: string(e.text, LIMITS.text), size: finite(e.size, 4, 200), bold: boolean(e.bold), align: e.align as Align, color: color() };
      case "image": {
        const src = string(e.src, LIMITS.image * 2);
        if (src.length > LIMITS.image) throw new DesignError("imageTooLarge");
        if (!IMAGE.test(src)) throw new DesignError("imageType");
        const picture: ImageElement = { ...box, kind: "image", src };
        if (e.tone !== undefined) {
          if (!TONES.includes(e.tone as Tone)) throw new DesignError("invalid");
          if (e.tone !== "dither") picture.tone = e.tone as Tone;
        }
        if (e.cut !== undefined) picture.cut = whole(e.cut, CUT.low, CUT.high);
        return picture;
      }
      case "rect":
      case "line": {
        const shape: ShapeElement = { ...box, kind: e.kind, stroke: finite(e.stroke, 0.05, 20), color: color() };
        if (e.dash !== undefined) {
          const d = e.dash as Record<string, unknown> | null;
          if (!d || typeof d !== "object") throw new DesignError("invalid");
          shape.dash = { length: finite(d.length, DASH.length[0], DASH.length[1]), gap: finite(d.gap, DASH.gap[0], DASH.gap[1]), round: boolean(d.round) };
        }
        return shape;
      }
      default:
        throw new DesignError("invalid");
    }
  });
  return {
    schema: SCHEMA,
    name: string(v.name, 120),
    width: finite(v.width, LIMITS.side[0], LIMITS.side[1]),
    height: finite(v.height, LIMITS.side[0], LIMITS.side[1]),
    dpi: v.dpi as Dpi,
    elements,
    columns,
    rows,
  };
}

export const newId = (taken: Iterable<string>): string => {
  const used = new Set(taken);
  for (let n = used.size + 1; ; n++) if (!used.has(`e${n}`)) return `e${n}`;
};

/** A new element of a kind, sized sensibly for the label and placed in its middle. */
export function newElement(label: Label, kind: Kind, image = ""): Element {
  const id = newId(label.elements.map((element) => element.id));
  const place = (w: number, h: number) => {
    const width = round(Math.min(w, label.width)), height = round(Math.min(h, label.height));
    return { id, w: width, h: height, ...freeSpot(label, width, height), rotation: 0 as Rotation };
  };
  switch (kind) {
    case "barcode": return { ...place(label.width * 0.8, label.height * 0.4), kind, type: "code128", data: "MATE-2026-001", showText: true };
    case "text": return { ...place(label.width * 0.7, 6), kind, text: "Text", size: 12, bold: false, align: "center", color: "#000000" };
    case "image": return { ...place(label.width * 0.3, label.width * 0.3), kind, src: image };
    case "rect": return { ...place(label.width * 0.5, label.height * 0.4), kind, stroke: 0.4, color: "#000000" };
    case "line": return { ...place(label.width * 0.8, 3), kind, stroke: 0.4, color: "#000000" };
  }
}

/**
 * Where a new element goes. The middle of the label if nothing is there; else
 * the clear spot nearest the middle. Dropped straight onto an element of the
 * same look it would be invisible: one more barcode on top of the same barcode,
 * and deleting it would seem to do nothing. With no clear spot anywhere it is
 * stepped away from whatever sits at the same place, so it at least shows.
 */
export function freeSpot(label: Label, width: number, height: number): { x: number; y: number } {
  const centre = { x: (label.width - width) / 2, y: (label.height - height) / 2 };
  const overlaps = (x: number, y: number) => label.elements.some((other) => other.x < x + width && x < other.x + other.w && other.y < y + height && y < other.y + other.h);
  let best: { x: number; y: number } | null = null, nearest = Infinity;
  for (let y = 0; y <= label.height - height + 1e-9; y += 1)
    for (let x = 0; x <= label.width - width + 1e-9; x += 1) {
      const distance = Math.hypot(x - centre.x, y - centre.y);
      if (distance < nearest && !overlaps(x, y)) {
        best = { x, y };
        nearest = distance;
      }
    }
  if (best) return { x: round(best.x), y: round(best.y) };
  let { x, y } = centre;
  for (let step = 0; step < 40 && label.elements.some((other) => Math.abs(other.x - x) < 1.5 && Math.abs(other.y - y) < 1.5); step++) {
    x += 3;
    y += 3;
  }
  return { x: round(x), y: round(y) };
}

export function newLabel(): Label {
  const label: Label = { schema: SCHEMA, name: "Label", width: 60, height: 40, dpi: 300, elements: [], columns: [], rows: [] };
  const title = newElement(label, "text");
  label.elements.push({ ...title, x: 4, y: 4, w: 52, h: 7, text: "Product name", size: 14, bold: true } as TextElement);
  const code = newElement(label, "barcode");
  label.elements.push({ ...code, x: 4, y: 13, w: 52, h: 18 });
  const note = newElement(label, "text");
  label.elements.push({ ...note, x: 4, y: 33, w: 52, h: 4, text: "Batch 2026-11", size: 8 } as TextElement);
  return label;
}

/** What a layout made for a named stock is called until its owner adds their own words. */
export const paperPrefix = (width: number, height: number, stock = "") =>
  `${stock ? stock + " · " : ""}${width} × ${height} mm - `;
/**
 * The starting label on a given paper, as another tool hands it over: same three
 * elements, scaled to the sheet, and named after the stock so that layouts for
 * different rolls stay apart in the list.
 */
export function labelOnPaper(width: number, height: number, dpi: number, stock = ""): Label {
  const [low, high] = LIMITS.side;
  if (![width, height].every((n) => Number.isFinite(n) && n >= low && n <= high)) throw new DesignError("invalid");
  const base = newLabel(), kx = width / base.width, ky = height / base.height, k = Math.min(kx, ky);
  return validateLabel({
    ...base,
    name: paperPrefix(width, height, stock.replace(/[\u0000-\u001f]/g, "").slice(0, 60)),
    width,
    height,
    dpi: DPIS.includes(dpi as Dpi) ? dpi : 300,
    elements: base.elements.map((element) => ({
      ...element,
      x: round(element.x * kx),
      y: round(element.y * ky),
      w: round(element.w * kx),
      h: round(element.h * ky),
      ...(element.kind === "text" ? { size: Math.max(5, Math.round(element.size * k)) } : {}),
    })),
  });
}

/** `${column}` (or plain `{column}`) becomes that column's value in the row. A name that is not a column stays as typed. */
const FIELD = /\$?\{([^{}]+)\}/g;
export function fill(text: string, label: Label, row: number): string {
  const values = label.rows[row];
  if (!values) return text;
  return text.replace(FIELD, (whole, name: string) => {
    const index = label.columns.indexOf(name.trim());
    return index < 0 ? whole : values[index];
  });
}
/** Names in braces that are not columns: usually a typo, and it would print as typed. */
export function unknownFields(text: string, label: Label): string[] {
  return [...text.matchAll(FIELD)].map((match) => match[1].trim()).filter((name) => !label.columns.includes(name));
}

export type IssueCode = "tooSmall" | "fineBar" | "fineModule" | "belowRetail" | "encode" | "outside" | "unknownField";
export interface Issue {
  id: string;
  code: IssueCode;
  /** The encoder's own words for `encode`; the size drawn, in millimetres, for the three about size; the names for `unknownField`. */
  detail?: string;
  /** The size it should be at least, in millimetres, for the three about size. */
  limit?: string;
}

interface Fitted {
  /** The drawing itself, in pixels of the resolution it was fitted for. */
  inner: string;
  pixels: [number, number];
  width: number;
  height: number;
  module: number;
}
const fitted = new Map<string, Fitted | Error | "tooSmall">();

/**
 * The largest rendering of a barcode that fits a box while every bar stays a
 * whole number of printer dots wide. Stretching a barcode to an arbitrary size
 * makes its bars uneven on a real print head, which is the usual reason a
 * resized barcode stops scanning; so the box only ever chooses between sizes
 * that print exactly.
 */
export function fitBarcode(element: Pick<BarcodeElement, "type" | "showText" | "quiet">, data: string, dpi: number, width: number, height: number): Fitted | "tooSmall" {
  const key = [element.type, element.showText, element.quiet ?? "", dpi, width.toFixed(2), height.toFixed(2), data].join("|");
  let result = fitted.get(key);
  if (result === undefined) {
    try {
      result = fit(element, data, dpi, width, height);
    } catch (error) {
      result = error instanceof Error ? error : Error(String(error));
    }
    if (fitted.size > 400) fitted.clear();
    fitted.set(key, result);
  }
  if (result instanceof Error) throw result;
  return result;
}
/** The encoder draws each module of a matrix code two units wide; everything else, stacked codes included, one. */
const MATRIX = /qr|datamatrix|aztec|hanxin|dotcode|maxicode|codeone|ultracode|mailmark/;
function fit(element: Pick<BarcodeElement, "type" | "showText" | "quiet">, data: string, dpi: number, width: number, height: number): Fitted | "tooSmall" {
  const type = catalog.find((entry) => entry.id === element.type);
  if (!type) throw Error("Unknown barcode format.");
  const dot = 25.4 / dpi;
  const unit = MATRIX.test(type.id) ? 2 : 1;
  // The encoder refuses nominal modules under 0.08 mm, which is two dots at 600 dpi.
  const least = Math.ceil(0.08 / dot - 1e-9);
  const most = Math.floor(5 / dot);
  const text = (dots: number) => Math.min(48, Math.max(5, dots * dot * 30));
  const quiet = (element.quiet ?? standardQuiet(type.id)) * unit;
  const design = (dots: number, bars: number, margin: number, words = true) => ({
    ...defaultDesign(), type: element.type, data, dpi, name: "",
    showText: words && element.showText && !type.twoDimensional, textSize: text(dots),
    module: dots * dot, height: bars, quietX: margin * dots * dot, quietY: type.twoDimensional ? margin * dots * dot : 0,
    foreground: "#000000", transparent: true,
  });
  // The bars alone say how large it could possibly be. The text under them is
  // left out of this measure: at the smallest module it is far wider than the
  // bars, which says nothing about how wide it is at a size worth printing.
  const bare = encode(design(least, 10, 0, false));
  let dots = Math.min(most, Math.floor(width / dot / (bare.width / least + 2 * quiet) + 1e-9));
  if (!type.adjustableHeight)
    // Nothing but the module size changes how tall these are.
    dots = Math.min(dots, Math.floor(height / dot / (bare.height / least + (type.twoDimensional ? 2 * quiet : 0)) + 1e-9));
  // Then the real thing, text and all, stepping down until it is inside the box.
  for (; dots >= least; dots--) {
    let bars = 10;
    let drawn = encode(design(dots, bars, quiet));
    let fits = true;
    if (type.adjustableHeight)
      // Whatever the encoder adds around the bars (the digits, mostly) is found by
      // drawing it; rounding to whole dots can leave it a dot over, so look again.
      for (let attempt = 0; attempt < 3 && Math.abs(drawn.heightMm - height) > 0.005; attempt++) {
        bars = Math.min(300, bars + height - drawn.heightMm - (attempt ? dot / 2 : 0));
        if (bars < 2) {
          fits = false;
          break;
        }
        drawn = encode(design(dots, bars, quiet));
        if (drawn.heightMm <= height + 0.005 && attempt) break;
      }
    if (!fits || drawn.widthMm > width + 0.01 || drawn.heightMm > height + 0.01) continue;
    return {
      inner: drawn.svg.replace(/^.*?<svg[^>]*>/s, "").replace(/<\/svg>\s*$/, ""),
      pixels: [drawn.width, drawn.height],
      width: drawn.widthMm,
      height: drawn.heightMm,
      module: drawn.actualModule * unit,
    };
  }
  return "tooSmall";
}

/**
 * Rules of thumb, not a standard: under these, many general-purpose scanners
 * and thermal printers struggle, and a printed sample is worth testing. `bar`
 * is the narrowest bar of a linear or stacked code (7.5 mil); `square` is the
 * side of one square of a matrix code (10 mil).
 */
export const FINE = { bar: 0.19, square: 0.25 };
/**
 * EAN and UPC are different: GS1 fixes their narrowest bar at 0.33 mm and
 * allows it down to 80% of that at a shop's checkout, no further.
 */
export const RETAIL = { types: /^(ean13|ean8|upca|upce|isbn|ismn|issn)(composite)?$/, least: 0.264 };
/** The smallest sensible narrowest element for a format, and which warning says so. */
export function leastModule(type: string): { limit: number; code: "fineBar" | "fineModule" | "belowRetail" } {
  if (RETAIL.types.test(type)) return { limit: RETAIL.least, code: "belowRetail" };
  return MATRIX.test(type) ? { limit: FINE.square, code: "fineModule" } : { limit: FINE.bar, code: "fineBar" };
}
const POINT = 25.4 / 72;

/** One label as an SVG measured in millimetres, with whatever is wrong with it. */
/** `inked` holds, by element id, a picture already turned into printer dots; it is drawn dot for dot. */
export function renderLabel(label: Label, row = 0, inked: Record<string, string> = {}): { svg: string; issues: Issue[] } {
  const issues: Issue[] = [];
  const dots = dotsPerMm(label.dpi);
  const parts = label.elements.map((element) => {
    const turned = element.rotation === 90 || element.rotation === 270;
    // The element's own width and height, before it is turned to sit in its box.
    const w = turned ? element.h : element.w, h = turned ? element.w : element.h;
    if (element.x + element.w <= 0 || element.y + element.h <= 0 || element.x >= label.width || element.y >= label.height)
      issues.push({ id: element.id, code: "outside" });
    let content: string;
    switch (element.kind) {
      case "barcode": {
        const missing = unknownFields(element.data, label);
        if (label.rows.length && missing.length) issues.push({ id: element.id, code: "unknownField", detail: missing.join(", ") });
        const empty = `<rect width="${w}" height="${h}" fill="none" stroke="#b42318" stroke-width="0.3" stroke-dasharray="1 1"/><path d="M0 0L${w} ${h}M${w} 0L0 ${h}" stroke="#b42318" stroke-width="0.2"/>`;
        try {
          const drawn = fitBarcode(element, fill(element.data, label, row), printDpi(label.dpi), w, h);
          if (drawn === "tooSmall") {
            issues.push({ id: element.id, code: "tooSmall" });
            content = empty;
          } else {
            const least = leastModule(element.type);
            if (drawn.module < least.limit - 1e-6)
              issues.push({ id: element.id, code: least.code, detail: drawn.module.toFixed(3), limit: least.limit.toFixed(3) });
            // Placed by hand rather than through the box's middle: the bars are whole
            // dots wide, and only stay so on paper if they also start on a dot.
            const [bw, bh] = turned ? [drawn.height, drawn.width] : [drawn.width, drawn.height];
            const left = Math.round((element.x + (element.w - bw) / 2) * dots) / dots, top = Math.round((element.y + (element.h - bh) / 2) * dots) / dots;
            const origin = { 0: [left, top], 90: [left + bw, top], 180: [left + bw, top + bh], 270: [left, top + bh] }[element.rotation];
            return `<g transform="translate(${origin[0].toFixed(4)} ${origin[1].toFixed(4)}) rotate(${element.rotation})"><svg width="${drawn.width.toFixed(4)}" height="${drawn.height.toFixed(4)}" viewBox="0 0 ${drawn.pixels[0]} ${drawn.pixels[1]}">${drawn.inner}</svg></g>`;
          }
        } catch (error) {
          issues.push({ id: element.id, code: "encode", detail: error instanceof Error ? error.message : String(error) });
          content = empty;
        }
        break;
      }
      case "text": {
        const missing = unknownFields(element.text, label);
        if (label.rows.length && missing.length) issues.push({ id: element.id, code: "unknownField", detail: missing.join(", ") });
        const size = element.size * POINT;
        const x = element.align === "left" ? 0 : element.align === "center" ? w / 2 : w;
        const anchor = element.align === "left" ? "start" : element.align === "center" ? "middle" : "end";
        content = fill(element.text, label, row).split("\n").map((line, index) =>
          `<text x="${round(x)}" y="${round(size * (0.92 + index * 1.2))}" text-anchor="${anchor}" fill="${element.color}" font-family="Arial,Helvetica,sans-serif" font-size="${round(size)}"${element.bold ? ' font-weight="700"' : ""}>${xml(line)}</text>`).join("");
        break;
      }
      case "image": {
        const dotted = inked[element.id];
        if (dotted) {
          // Like a barcode: whole dots, starting on a dot, or the scattered dots would smear.
          const dw = Math.max(1, Math.round(w * dots)) / dots, dh = Math.max(1, Math.round(h * dots)) / dots;
          const [bw, bh] = turned ? [dh, dw] : [dw, dh];
          const left = Math.round((element.x + (element.w - bw) / 2) * dots) / dots, top = Math.round((element.y + (element.h - bh) / 2) * dots) / dots;
          const origin = { 0: [left, top], 90: [left + bw, top], 180: [left + bw, top + bh], 270: [left, top + bh] }[element.rotation];
          return `<g transform="translate(${origin[0].toFixed(4)} ${origin[1].toFixed(4)}) rotate(${element.rotation})"><image href="${xml(dotted)}" width="${dw.toFixed(4)}" height="${dh.toFixed(4)}" preserveAspectRatio="none" style="image-rendering:pixelated"/></g>`;
        }
        content = `<image href="${xml(element.src)}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet"/>`;
        break;
      }
      case "rect": {
        const s = Math.min(element.stroke, w, h);
        content = `<rect x="${round(s / 2)}" y="${round(s / 2)}" width="${round(w - s)}" height="${round(h - s)}" fill="none" stroke="${element.color}" stroke-width="${s}"${dashes(element)}/>`;
        break;
      }
      case "line":
        content = `<line x1="0" y1="${round(h / 2)}" x2="${w}" y2="${round(h / 2)}" stroke="${element.color}" stroke-width="${element.stroke}"${dashes(element)}/>`;
        break;
    }
    const cx = round(element.x + element.w / 2), cy = round(element.y + element.h / 2);
    return `<g transform="translate(${cx} ${cy}) rotate(${element.rotation}) translate(${round(-w / 2)} ${round(-h / 2)})">${content}</g>`;
  });
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${label.width}mm" height="${label.height}mm" viewBox="0 0 ${label.width} ${label.height}"><rect width="100%" height="100%" fill="#ffffff"/>${parts.join("")}</svg>`,
    issues,
  };
}

/** How many labels a print makes: one per row of the table, or the one label when there is none. */
export const labelCount = (label: Label) => Math.max(1, label.rows.length);

/** Every label on its own page of exactly the label's size, for the system print dialog. */
export function labelDocument(label: Label, inked: Record<string, string> = {}): string {
  const pages = Array.from({ length: labelCount(label) }, (_, row) => `<div class="page">${renderLabel(label, row, inked).svg}</div>`);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${xml(label.name)}</title><style>@page{size:${label.width}mm ${label.height}mm;margin:0}html,body{margin:0;padding:0;background:#fff}.page{width:${label.width}mm;height:${label.height}mm;overflow:hidden;break-after:page;page-break-after:always}.page:last-child{break-after:auto;page-break-after:auto}.page svg{display:block;width:${label.width}mm;height:${label.height}mm}</style></head><body>${pages.join("")}</body></html>`;
}

/** A pasted or imported table: the first line names the columns. */
export function tableFrom(cells: string[][]): Pick<Label, "columns" | "rows"> {
  if (!cells.length) return { columns: [], rows: [] };
  const seen = new Set<string>();
  const columns = cells[0].map((name, index) => {
    let clean = name.trim().replace(/[{}]/g, "").slice(0, 80) || `Column ${index + 1}`;
    for (let n = 2; seen.has(clean); n++) clean = `${clean.replace(/ \d+$/, "")} ${n}`;
    seen.add(clean);
    return clean;
  });
  if (columns.length > LIMITS.columns) throw new DesignError("tooManyColumns");
  const rows = cells.slice(1).map((row) => columns.map((_, index) => (row[index] ?? "").slice(0, LIMITS.cell)));
  if (rows.length > LIMITS.rows) throw new DesignError("tooManyRows");
  return { columns, rows };
}

export type Stack = "forward" | "backward" | "front" | "back";
/**
 * Changes what is drawn over what. One step forward or backward passes the
 * nearest element that this one actually overlaps: stepping past things lying
 * elsewhere on the label would change nothing anyone can see.
 */
export function restack(label: Label, id: string, to: Stack): Label {
  const from = label.elements.findIndex((element) => element.id === id);
  if (from < 0) return label;
  const moving = label.elements[from];
  const overlaps = (other: Element) => other.x < moving.x + moving.w && moving.x < other.x + other.w && other.y < moving.y + moving.h && moving.y < other.y + other.h;
  const last = label.elements.length - 1;
  let target = to === "front" ? last : to === "back" ? 0 : from;
  if (to === "forward") {
    target = last;
    for (let index = from + 1; index <= last; index++) if (overlaps(label.elements[index])) { target = index; break; }
  } else if (to === "backward") {
    target = 0;
    for (let index = from - 1; index >= 0; index--) if (overlaps(label.elements[index])) { target = index; break; }
  }
  if (target === from) return label;
  const elements = label.elements.filter((element) => element.id !== id);
  elements.splice(target, 0, moving);
  return { ...label, elements };
}

// Moving and resizing, kept apart from the screen so they can be tested.

export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const MIN_SIDE = 2;

/** The nearest of the lines to snap to, if one is within reach. */
export function snap(value: number, lines: number[], reach: number): number | null {
  let best: number | null = null;
  for (const line of lines) if (Math.abs(line - value) <= reach && (best === null || Math.abs(line - value) < Math.abs(best - value))) best = line;
  return best;
}
/** The lines other things offer: the label's edges and middle, and every other element's. */
export function snapLines(label: Label, except: string): { x: number[]; y: number[] } {
  const x = [0, label.width / 2, label.width], y = [0, label.height / 2, label.height];
  for (const element of label.elements) {
    if (element.id === except) continue;
    x.push(element.x, element.x + element.w / 2, element.x + element.w);
    y.push(element.y, element.y + element.h / 2, element.y + element.h);
  }
  return { x, y };
}
export interface Moved {
  x: number;
  y: number;
  w: number;
  h: number;
  /** The lines it snapped to, for the editor to draw. */
  guides: { x?: number; y?: number };
}
/** Drag the whole box. An edge or the middle catches on a nearby line; otherwise it lands on a 0.5 mm step. */
export function move(box: Box, dx: number, dy: number, lines: { x: number[]; y: number[] } | null, reach: number): Moved {
  const along = (start: number, size: number, delta: number, candidates: number[] | undefined) => {
    const raw = start + delta;
    if (candidates)
      for (const offset of [0, size / 2, size]) {
        const line = snap(raw + offset, candidates, reach);
        if (line !== null) return { at: round(line - offset), guide: line };
      }
    return { at: Math.round(raw * 2) / 2, guide: undefined };
  };
  const x = along(box.x, box.w, dx, lines?.x), y = along(box.y, box.h, dy, lines?.y);
  return { x: x.at, y: y.at, w: box.w, h: box.h, guides: { x: x.guide, y: y.guide } };
}
/** Drag one handle. The opposite side stays where it is and the box never gets smaller than MIN_SIDE. */
export function resize(box: Box, handle: Handle, dx: number, dy: number, lines: { x: number[]; y: number[] } | null, reach: number): Moved {
  let left = box.x, right = box.x + box.w, top = box.y, bottom = box.y + box.h;
  const guides: Moved["guides"] = {};
  const edge = (raw: number, candidates: number[] | undefined, axis: "x" | "y") => {
    const line = candidates ? snap(raw, candidates, reach) : null;
    if (line !== null) guides[axis] = line;
    return line ?? Math.round(raw * 2) / 2;
  };
  if (handle.includes("w")) left = Math.min(edge(left + dx, lines?.x, "x"), right - MIN_SIDE);
  if (handle.includes("e")) right = Math.max(edge(right + dx, lines?.x, "x"), left + MIN_SIDE);
  if (handle.includes("n")) top = Math.min(edge(top + dy, lines?.y, "y"), bottom - MIN_SIDE);
  if (handle.includes("s")) bottom = Math.max(edge(bottom + dy, lines?.y, "y"), top + MIN_SIDE);
  return { x: round(left), y: round(top), w: round(right - left), h: round(bottom - top), guides };
}
/** A square code stays square while a handle is pulled: the edge pulled sets the side, the opposite edge stays put. */
export function resizeSquare(box: Box, handle: Handle, dx: number, dy: number, lines: { x: number[]; y: number[] } | null, reach: number): Moved {
  const free = resize(box, handle, dx, dy, lines, reach);
  const sideways = handle === "e" || handle === "w", upright = handle === "n" || handle === "s";
  const side = sideways ? free.w : upright ? free.h : Math.max(free.w, free.h);
  const x = handle.includes("w") ? box.x + box.w - side : handle.includes("e") ? box.x : box.x + (box.w - side) / 2;
  const y = handle.includes("n") ? box.y + box.h - side : handle.includes("s") ? box.y : box.y + (box.h - side) / 2;
  return { x: round(x), y: round(y), w: side, h: side, guides: sideways ? { x: free.guides.x } : upright ? { y: free.guides.y } : free.guides };
}
