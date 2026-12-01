import { render, drawingSVG, type RenderOptions } from "@bwip-js/generic";
import { catalog, validateDesign, xml, type Design } from "./model";
export function checkDigit(body: string) {
  if (!/^\d+$/.test(body)) throw Error("Use digits only.");
  let sum = 0;
  for (let i = body.length - 1, w = 3; i >= 0; i--, w = 4 - w)
    sum += Number(body[i]) * w;
  return String((10 - (sum % 10)) % 10);
}
export function prepareData(d: Design) {
  const type = catalog.find((t) => t.id === d.type)!;
  let data = d.data;
  if (d.hexInput) {
    if (!/^(?:[0-9a-f]{2}\s*)+$/i.test(data))
      throw Error("Hex input needs complete byte pairs, e.g. 41 42 43.");
    data = data
      .replace(/\s/g, "")
      .match(/../g)!
      .map((h) => String.fromCharCode(parseInt(h, 16)))
      .join("");
  }
  if (!data.length) throw Error("Enter data to create a barcode.");
  if (type.digits) {
    if (
      !/^\d+$/.test(data) ||
      ![type.digits - 1, type.digits].includes(data.length)
    )
      throw Error(
        `Enter ${type.digits - 1} digits, or ${type.digits} with a check digit.`,
      );
    const digit = checkDigit(
      data.length === type.digits ? data.slice(0, -1) : data,
    );
    if (data.length === type.digits - 1) data += digit;
    else if (data.at(-1) !== digit)
      throw Error(`Check digit should be ${digit}.`);
  }
  return data;
}
function contrast(a: string, b: string) {
  const lum = (h: string) => {
    const v = h
      .slice(1)
      .match(/../g)!
      .map((x) => parseInt(x, 16) / 255)
      .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  };
  const l = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l[0] + 0.05) / (l[1] + 0.05);
}
/**
 * How a caption is fitted into a label: a smaller size than the design's text, and at most
 * so many lines above and below (the last one kept ends in an ellipsis).
 */
export type CaptionFit = { size?: number; lines?: [number, number]; room?: number };
export function encode(d: Design, fit: CaptionFit = {}) {
  validateDesign(d);
  const type = catalog.find((t) => t.id === d.type)!;
  const data = prepareData(d);
  let advanced: Record<string, string | number | boolean>;
  try {
    advanced = JSON.parse(d.options);
  } catch {
    throw Error("Advanced options must be valid JSON.");
  }
  if (
    !advanced ||
    Array.isArray(advanced) ||
    typeof advanced !== "object" ||
    Object.entries(advanced).some(
      ([k, v]) =>
        !/^[a-z][a-z0-9]*$/i.test(k) ||
        !["string", "number", "boolean"].includes(typeof v) ||
        (typeof v === "number" && !Number.isFinite(v)),
    )
  )
    throw Error(
      "Advanced options need simple option names and string, number or boolean values.",
    );
  const pixelsPerModule = Math.max(1, Math.round((d.module * d.dpi) / 25.4));
  const actualModule = (pixelsPerModule * 25.4) / d.dpi;
  // bwip scale is in pixels per nominal module; physical dimensions come from the target DPI.
  const scale = pixelsPerModule;
  const options = {
    ...type.options,
    ...advanced,
    bcid: d.type,
    text: data,
    scale,
    ...(type.adjustableHeight
      ? { height: (d.height * d.dpi) / (72 * scale) }
      : {}),
    includetext: d.showText && type.showTextOption,
    textsize: (d.textSize * d.dpi) / (72 * scale),
    textxalign: d.textAlign,
    barcolor: d.foreground.slice(1),
    // Without a colour the encoder draws no backing rectangle at all.
    ...(d.transparent ? {} : { backgroundcolor: d.background.slice(1) }),
    textcolor: d.foreground.slice(1),
    paddingleft: (d.quietX * d.dpi) / (25.4 * scale),
    paddingright: (d.quietX * d.dpi) / (25.4 * scale),
    paddingtop: (d.quietY * d.dpi) / (25.4 * scale),
    paddingbottom: (d.quietY * d.dpi) / (25.4 * scale),
    inkspread: (d.reduction * d.dpi) / (25.4 * scale),
    dotty: d.dotty,
    includecheck: d.includeCheck,
    parse: d.parseEscapes,
    parsefnc: d.parseEscapes,
    binarytext: d.hexInput,
  } as RenderOptions;
  let svg: string;
  try {
    svg = render(options, drawingSVG());
  } catch (e) {
    throw Error(
      (e instanceof Error ? e.message : String(e)).replace(
        /^bwipp\.[^:]+:\s*/,
        "",
      ),
    );
  }
  const match = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!match) throw Error("Encoder returned an invalid image.");
  let width = +match[1],
    height = +match[2];
  if (width * height > 40_000_000 || width > 24000 || height > 24000)
    throw Error("Image too large; reduce DPI or content.");
  const fontpx = ((fit.size ?? d.textSize) * d.dpi) / 72;
  // Captions wrap to the barcode's width, and keep the line breaks typed into them.
  // On a label, the captions may use its whole width (fit.room, in mm across the caption).
  const across = fit.room ? Math.max(width, (fit.room * d.dpi) / 25.4) : width,
    shift = (across - width) / 2;
  const lineHeight = fontpx * 1.25,
    room = Math.max(fontpx, across - fontpx * 0.5);
  const wrapped = [d.captionAbove, d.captionBelow].map((text) =>
    text ? captionLines(text, fontpx, room) : [],
  );
  const [above, below] = wrapped.map((lines, i) =>
    fit.lines ? shorten(lines, fit.lines[i], fontpx, room) : lines,
  );
  const captionHeight = (lines: string[]) =>
    lines.length ? fontpx * 1.55 + (lines.length - 1) * lineHeight : 0;
  const top = captionHeight(above),
    bottom = captionHeight(below);
  let inner = svg.replace(/^.*?<svg[^>]*>/s, "").replace(/<\/svg>\s*$/, "");
  if (d.logo) {
    if (!["qrcode", "azteccode", "datamatrix"].includes(d.type))
      throw Error(
        "Logo overlays are available for QR, Aztec and Data Matrix only.",
      );
    const size = (Math.min(width, height) * d.logoPercent) / 100;
    inner += `<rect x="${(width - size) / 2 - 3}" y="${(height - size) / 2 - 3}" width="${size + 6}" height="${size + 6}" fill="${d.background}"/><image href="${d.logo}" x="${(width - size) / 2}" y="${(height - size) / 2}" width="${size}" height="${size}"/>`;
  }
  inner = `<g transform="translate(${shift} ${top})">${inner}</g>`;
  width = across;
  const caption = (lines: string[], y: number) =>
    lines
      .map(
        (text, i) =>
          `<text x="${width / 2}" y="${y + i * lineHeight}" text-anchor="middle" fill="${d.foreground}" font-family="Arial,sans-serif" font-size="${fontpx}">${xml(text)}</text>`,
      )
      .join("");
  inner += caption(above, fontpx * 1.15);
  inner += caption(below, top + height + fontpx * 1.15);
  height += top + bottom;
  if (d.rotation === 90) {
    inner = `<g transform="translate(${height} 0) rotate(90)">${inner}</g>`;
    [width, height] = [height, width];
  } else if (d.rotation === 180)
    inner = `<g transform="translate(${width} ${height}) rotate(180)">${inner}</g>`;
  else if (d.rotation === 270) {
    inner = `<g transform="translate(0 ${width}) rotate(-90)">${inner}</g>`;
    [width, height] = [height, width];
  }
  const warnings: string[] = [];
  // What ends up behind a transparent barcode is unknown here, so say what it
  // needs instead of comparing against a background that will not be drawn.
  if (d.transparent)
    warnings.push(
      "Transparent background. Place the barcode on a plain, light surface and test a printed sample.",
    );
  else if (contrast(d.foreground, d.background) < 4.5)
    warnings.push(
      "Low color contrast. Prefer dark bars on a light background.",
    );
  if (
    d.quietX < actualModule * (type.twoDimensional ? 4 : 10) ||
    d.quietY < (type.twoDimensional ? 4 : 1) * actualModule
  )
    warnings.push(
      "Small quiet zone. Check the requirements for this barcode format.",
    );
  if (d.logo || d.dotty || d.reduction)
    warnings.push(
      "Custom styling changes scan reliability. Test the exported and printed barcode.",
    );
  if (Math.abs(actualModule - d.module) > 0.005)
    warnings.push(
      `Module width aligned to ${pixelsPerModule} printer dots (${actualModule.toFixed(3)} mm).`,
    );
  svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${(width * 25.4) / d.dpi}mm" height="${(height * 25.4) / d.dpi}mm" viewBox="0 0 ${width} ${height}">${d.transparent ? "" : `<rect width="100%" height="100%" fill="${d.background}"/>`}${inner}</svg>`;
  return {
    svg,
    width,
    height,
    widthMm: (width * 25.4) / d.dpi,
    heightMm: (height * 25.4) / d.dpi,
    data,
    actualModule,
    pixelsPerModule,
    warnings,
    /** Lines the captions take, wrapped, before any limit. */
    captionLines: [wrapped[0].length, wrapped[1].length] as [number, number],
    /** Whether a limit left part of a caption out. */
    captionCut: above.length < wrapped[0].length || below.length < wrapped[1].length,
  };
}
/** The first lines of a caption, the last of them ending in an ellipsis that fits the room. */
function shorten(lines: string[], limit: number, fontpx: number, room: number) {
  if (lines.length <= limit) return lines;
  const kept = lines.slice(0, Math.max(0, limit));
  if (kept.length) {
    let last = kept[kept.length - 1];
    while (last && textWidth(last + "…", fontpx) > room) last = [...last].slice(0, -1).join("");
    kept[kept.length - 1] = last.trimEnd() + "…";
  }
  return kept;
}

// Ideographs, kana and Hangul may break between any two characters; other scripts at spaces.
const WIDE =
  /[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\u{20000}-\u{3fffd}]/u;
type Measure = { font: string; measureText(text: string): { width: number } };
let measure: Measure | null | undefined;
/** The width a line takes in the caption font: measured where a canvas exists, estimated otherwise. */
function textWidth(text: string, fontpx: number) {
  if (measure === undefined) {
    try {
      measure =
        typeof OffscreenCanvas === "undefined"
          ? null
          : (new OffscreenCanvas(1, 1).getContext("2d") as unknown as Measure | null);
    } catch {
      measure = null;
    }
  }
  if (measure) {
    measure.font = `${fontpx}px Arial,sans-serif`;
    return measure.measureText(text).width;
  }
  let em = 0;
  for (const c of text)
    em += WIDE.test(c) ? 1 : /[\sil.,:;!|'1]/.test(c) ? 0.3 : /[mwMW@%]/.test(c) ? 0.85 : 0.6;
  return em * fontpx;
}
/** A caption as the lines it is drawn in: the typed line breaks kept, each line wrapped to the room. */
export function captionLines(text: string, fontpx: number, room: number) {
  const lines: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, "\n").split("\n")) {
    const pieces = (paragraph.match(new RegExp(`${WIDE.source}|\\s+|(?:(?!${WIDE.source})\\S)+`, "gu")) ?? [])
      // A word wider than the room is broken where it reaches the edge.
      .flatMap((piece) => (textWidth(piece, fontpx) > room ? [...piece] : [piece]));
    let line = "";
    for (const piece of pieces) {
      if (line.trim() && textWidth(line + piece, fontpx) > room) {
        lines.push(line.trimEnd());
        line = piece.trimStart();
      } else line += piece;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
