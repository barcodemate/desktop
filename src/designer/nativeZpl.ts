// A label as ZPL the way the warehouse page sends it: every barcode the printer can draw
// itself goes as the printer's own barcode field, and only the inked parts of the rest
// (text, pictures, shapes, codes it cannot draw) go as small graphics. A label is then a
// few kilobytes instead of a whole bitmap, which is what makes Bluetooth worth using.
//
// Each native field is read back from the very symbol the preview draws and is only used
// when it describes that symbol exactly: the same module in dots, the same width in
// modules, the same rows and columns. Otherwise the code stays a picture, as before.
import { dotsPerMm, fill, fitBarcode, printDpi, renderLabel, type BarcodeElement, type Label } from "./core";
import { nativeCode128 } from "../warehouse/nativeCode128";
import { zlibSync } from "fflate";
import { zplUnits } from "../warehouse/errors";

type Bar = { left: number; top: number; height: number; width: number };
type Native = { field: string; inner: string };

const BAR_PATH = /<path stroke="#000000" stroke-width="([\d.]+)" d="([^"]+)"\s*\/>/g;
const SEGMENT = /M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)/g;

/** The bars of a linear code as the encoder draws them: one vertical stroke each, in printer dots. */
function readBars(inner: string): Bar[] {
  const bars: Bar[] = [];
  for (const path of inner.matchAll(BAR_PATH)) {
    const width = Number(path[1]);
    for (const m of path[2].matchAll(SEGMENT)) {
      if (m[1] !== m[3]) return [];
      bars.push({ left: +m[1] - width / 2, top: Math.min(+m[2], +m[4]), height: Math.abs(+m[2] - +m[4]), width });
    }
  }
  return bars.sort((a, b) => a.left - b.left);
}
/** The same drawing with the bars that `drop` picks taken out (the digits and anything else stay). */
function withoutBars(inner: string, drop: (height: number) => boolean) {
  return inner.replace(BAR_PATH, (whole, width: string, d: string) => {
    const kept = [...d.matchAll(SEGMENT)].filter((m) => !drop(Math.abs(+m[2] - +m[4]))).map((m) => m[0]);
    return kept.length ? `<path stroke="#000000" stroke-width="${width}" d="${kept.join("")}" />` : "";
  });
}
/** Every byte of the text as ^FH hex, so nothing in the data can be read as a ZPL command. */
const hex = (text: string) => [...new TextEncoder().encode(text)].map((b) => "_" + b.toString(16).padStart(2, "0").toUpperCase()).join("");
const whole = (value: number) => Math.abs(value - Math.round(value)) < 0.01;
/** The extent of a matrix code's filled shapes, in dots. */
function matrixBox(inner: string) {
  if (/stroke-width/.test(inner)) return null;
  const xs: number[] = [], ys: number[] = [];
  for (const path of inner.matchAll(/<path d="([^"]+)"/g))
    for (const point of path[1].matchAll(/([\d.]+) ([\d.]+)/g)) { xs.push(+point[1]); ys.push(+point[2]); }
  if (!xs.length) return null;
  return { left: Math.min(...xs), top: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

/** CRC-16-CCITT as ZPL checks a Z64 field: polynomial 0x1021, starting from 0, over the base64 text. */
export function zplCrc(text: string) {
  let crc = 0;
  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}
/** Bytes as ZPL's compressed graphic data: zlib, then base64, then its CRC (":Z64:…:CRC"). */
export function z64(bytes: Uint8Array) {
  const packed = zlibSync(bytes, { level: 9 });
  let binary = "";
  for (let i = 0; i < packed.length; i += 0x8000) binary += String.fromCharCode(...packed.subarray(i, i + 0x8000));
  const text = btoa(binary);
  return `:Z64:${text}:${zplCrc(text)}`;
}
/**
 * The inked parts of a picture as compressed graphic fields: each band of rows that holds
 * ink, cropped to its ink left and right, so blank paper is never sent. A field holds at most
 * 99,999 bytes before compression, so a tall band goes as several.
 */
export function inkFields(data: ArrayLike<number>, width: number, height: number, compress = true) {
  const inked = (i: number) => data[i + 3] > 127 && (data[i] + data[i + 1] + data[i + 2]) / 3 < 128;
  let out = "", top = -1, left = width, right = -1;
  const flush = (bottom: number) => {
    if (top < 0) return;
    const w = right - left + 1, stride = Math.ceil(w / 8), most = Math.max(1, Math.floor(99999 / stride));
    for (let start = top; start < bottom; start += most) {
      const rows = Math.min(most, bottom - start), bytes = new Uint8Array(rows * stride);
      for (let row = 0; row < rows; row++)
        for (let col = 0; col < w; col++)
          if (inked(((start + row) * width + left + col) * 4)) bytes[row * stride + (col >> 3)] |= 0x80 >> (col % 8);
      out += `^FO${left},${start}^GFA,${bytes.length},${bytes.length},${stride},${compress ? z64(bytes) : hexBytes(bytes)}^FS\n`;
    }
    top = -1; left = width; right = -1;
  };
  for (let row = 0; row < height; row++) {
    let occupied = false;
    for (let col = 0; col < width; col++)
      if (inked((row * width + col) * 4)) { occupied = true; left = Math.min(left, col); right = Math.max(right, col); }
    if (occupied && top < 0) top = row;
    if (!occupied) flush(row);
  }
  flush(height);
  return out;
}

const hexBytes = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
/** The whole label as one uncompressed picture from its top left corner, in strips of at most 99,999 bytes. */
function wholeField(data: ArrayLike<number>, width: number, height: number) {
  const stride = Math.ceil(width / 8), most = Math.max(1, Math.floor(99999 / stride));
  let out = "";
  for (let top = 0; top < height; top += most) {
    const rows = Math.min(most, height - top), bytes = new Uint8Array(rows * stride);
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < width; col++) {
        const i = ((top + row) * width + col) * 4;
        if (data[i + 3] > 127 && (data[i] + data[i + 1] + data[i + 2]) / 3 < 128) bytes[row * stride + (col >> 3)] |= 0x80 >> (col % 8);
      }
    out += `^FO0,${top}^GFA,${bytes.length},${bytes.length},${stride},${hexBytes(bytes)}^FS\n`;
  }
  return out;
}

/** Modules wide, bars and all, of the fixed-width retail codes. */
const RETAIL: Record<string, { modules: number; digits: number; command: (h: number) => string }> = {
  ean13: { modules: 95, digits: 12, command: (h) => `^BEN,${h},N,N` },
  upca: { modules: 95, digits: 11, command: (h) => `^BUN,${h},N,N,Y` },
  ean8: { modules: 67, digits: 7, command: (h) => `^B8N,${h},N,N` },
};

/** How far below its ^FO a printer sets a ^BQ symbol: the ^BY bar height, set to its least just before. */
const QR_DROP = 10;
/** The printer's own field for one drawn code, placed at (x, y) dots, or null when it would not be the same symbol. */
export function nativeField(type: string, data: string, inner: string, module: number, x: number, y: number): Native | null {
  // ^BY takes 1 to 10 dots a module, ^BQ a magnification of 1 to 10; ^BX any whole number of dots.
  if (!Number.isInteger(module) || module < 1 || (type !== "datamatrix" && module > 10)) return null;
  if (type === "code128") {
    let code: ReturnType<typeof nativeCode128>;
    try { code = nativeCode128(inner, module); } catch { return null; }
    return {
      field: `^FO${x + Math.round(code.x)},${y + Math.round(code.y)}^BY${module},2,${code.height}^BCN,${code.height},N,N,N,N^FH_^FD${code.hex}^FS\n`,
      inner: withoutBars(inner, () => true),
    };
  }
  const retail = RETAIL[type];
  if (retail) {
    const bars = readBars(inner);
    const digits = data.replace(/\s/g, "");
    if (!bars.length || !/^\d+$/.test(digits) || ![retail.digits, retail.digits + 1].includes(digits.length)) return null;
    if (bars.some((b) => !whole(b.width / module))) return null;
    const first = bars[0].left, last = Math.max(...bars.map((b) => b.left + b.width));
    if (!whole((last - first) / module) || Math.round((last - first) / module) !== retail.modules) return null;
    // The guard bars reach lower when the digits are shown; the printer's bars are all the short
    // height, so the guards' longer strokes stay in the picture, drawn over the same place.
    const height = Math.min(...bars.map((b) => b.height)), top = Math.min(...bars.map((b) => b.top));
    return {
      field: `^FO${x + Math.round(first)},${y + Math.round(top)}^BY${module},2,${height}${retail.command(height)}^FD${digits.slice(0, retail.digits)}^FS\n`,
      inner: withoutBars(inner, (h) => Math.abs(h - height) < 0.01),
    };
  }
  if (type === "code39") {
    const bars = readBars(inner);
    if (!bars.length || !/^[0-9A-Z \-.$/+%]+$/.test(data)) return null;
    const widths = [...new Set(bars.map((b) => b.width))].sort((a, b) => a - b);
    if (widths.length !== 2 || widths[0] !== module) return null;
    const ratio = widths[1] / module;
    if (ratio < 2 || ratio > 3 || !whole(ratio * 10)) return null;
    // Nine elements a character, three of them wide, and a narrow gap between characters.
    const characters = data.length + 2, first = bars[0].left, last = Math.max(...bars.map((b) => b.left + b.width));
    if (Math.abs(last - first - (characters * (6 + 3 * ratio) + characters - 1) * module) > 0.5) return null;
    const height = bars[0].height;
    if (bars.some((b) => b.height !== height)) return null;
    return {
      field: `^FO${x + Math.round(first)},${y + Math.round(bars[0].top)}^BY${module},${ratio.toFixed(1)},${height}^B3N,N,${height},N,N^FD${data}^FS\n`,
      inner: withoutBars(inner, () => true),
    };
  }
  if (type === "qrcode" || type === "datamatrix") {
    const box = matrixBox(inner);
    if (!box || !whole(box.width / module) || !whole(box.height / module)) return null;
    const columns = Math.round(box.width / module), rows = Math.round(box.height / module);
    const at = `^FO${x + Math.round(box.left)},${y + Math.round(box.top)}`;
    const shapes = inner.replace(/<path d="[^"]+"[^>]*\/>/g, "");
    if (type === "qrcode") {
      // Model 2, error correction M as the preview encodes it, the encoder's choice of mode.
      if (columns !== rows || columns < 21 || columns > 177 || (columns - 21) % 4) return null;
      // A Zebra printer sets ^BQ lower than its ^FO by the bar height ^BY last set: after a Code 128
      // 360 dots tall, a QR code printed 30 mm low (ZD621, 2026-12-04). So the height is set to its
      // least, 10 dots, and the field starts 10 dots higher; a code nearer the top than that stays a picture.
      const top = y + Math.round(box.top) - QR_DROP;
      if (top < 0) return null;
      return { field: `^BY${module},2,${QR_DROP}^FO${x + Math.round(box.left)},${top}^BQN,2,${module}^FH_^FDMA,${hex(data)}^FS\n`, inner: shapes };
    }
    // ECC 200 with the preview's own rows and columns, so the printer makes the same size of symbol.
    if (/[^\x20-\x7e]|~/.test(data)) return null;
    return { field: `${at}^BXN,${module},200,${columns},${rows},6,~^FH_^FD${hex(data)}^FS\n`, inner: shapes };
  }
  return null;
}

/**
 * One label, row `row`, as a ZPL job of its own. `rasterize` draws an SVG at the label's
 * size in printer dots and gives back its RGBA pixels.
 */
/**
 * How a label goes to the printer. "native": barcodes as the printer's own fields, the rest as
 * compressed graphics (the default). "hex": the same, graphics uncompressed. "bitmap": the whole
 * label as one uncompressed picture, as it was first sent; kept to tell a printer's trouble apart.
 */
export type ZplStyle = "native" | "hex" | "bitmap";
export async function nativeLabelZpl(label: Label, row: number, inked: Record<string, string>, rasterize: (svg: string, width: number, height: number) => Promise<ArrayLike<number>>, style: ZplStyle = "native"): Promise<string> {
  const dots = dotsPerMm(label.dpi);
  const width = Math.round(label.width * dots), height = Math.round(label.height * dots);
  let svg = renderLabel(label, row, inked).svg, natives = "", from = 0;
  for (const element of label.elements) {
    if (style === "bitmap" || element.kind !== "barcode" || element.rotation !== 0) continue;
    const code = element as BarcodeElement, data = fill(code.data, label, row);
    let drawn: ReturnType<typeof fitBarcode>;
    try { drawn = fitBarcode(code, data, printDpi(label.dpi), element.w, element.h); } catch { continue; }
    if (drawn === "tooSmall") continue;
    // Where the label put this code: the group that holds its drawing.
    const at = svg.indexOf(drawn.inner, from);
    if (at < 0) continue;
    const start = svg.lastIndexOf('<g transform="translate(', at - 1); // The drawing itself opens with a translate too.
    const place = /^<g transform="translate\(([\d.-]+) ([\d.-]+)\) rotate\(0\)"><svg [^>]*>$/.exec(svg.slice(start, at));
    if (!place) continue;
    const native = nativeField(code.type, data, drawn.inner, Math.round(drawn.module * dots), Math.round(+place[1] * dots), Math.round(+place[2] * dots));
    if (!native) { from = at + drawn.inner.length; continue; }
    natives += native.field;
    svg = svg.slice(0, at) + native.inner + svg.slice(at + drawn.inner.length);
    from = at + native.inner.length;
  }
  const pixels = await rasterize(svg, width, height);
  const units = zplUnits(label.dpi);
  const pictures = style === "bitmap" ? wholeField(pixels, width, height) : inkFields(pixels, width, height, style === "native");
  return `^XA\n^MUD,${units},${units}\n^PW${width}\n^LL${height}\n^LS0\n^LT0\n^LH0,0\n^CI28\n${pictures}${natives}^PQ1^XZ\n`;
}
