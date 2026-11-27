// A free layout goes to a Zebra printer as a picture: the whole label drawn at
// the head's own resolution, one pixel per dot, and sent as a graphic. What
// prints is then exactly what the editor shows, whatever is on the label; the
// price is that text is drawn by the browser, not by the printer's own fonts.
import { dotsPerMm, type Dpi } from "./core";
import { zplUnits } from "../warehouse/errors";

/** The size of a label in dots of the head. */
export const labelDots = (width: number, height: number, dpi: Dpi): [number, number] => [Math.round(width * dotsPerMm(dpi)), Math.round(height * dotsPerMm(dpi))];

/**
 * One label. `pixels` is RGBA, as a canvas gives it; anything darker than
 * mid-grey prints. ^GF takes at most 99,999 bytes, so a tall label goes as
 * several strips.
 */
export function bitmapZpl(pixels: ArrayLike<number>, width: number, height: number, dpi: Dpi): string {
  if (pixels.length !== width * height * 4) throw Error("invalid");
  const stride = Math.ceil(width / 8), rowsPerStrip = Math.max(1, Math.floor(99999 / stride));
  const units = zplUnits(dpi);
  let out = `^XA\n^MUD,${units},${units}\n^PW${width}\n^LL${height}\n^LS0\n^LT0\n^LH0,0\n`;
  for (let top = 0; top < height; top += rowsPerStrip) {
    const rows = Math.min(rowsPerStrip, height - top), bytes = new Uint8Array(rows * stride);
    for (let row = 0; row < rows; row++)
      for (let column = 0; column < width; column++) {
        const at = ((row + top) * width + column) * 4;
        // Transparent counts as paper.
        const ink = pixels[at + 3] >= 128 && (pixels[at] + pixels[at + 1] + pixels[at + 2]) / 3 < 128;
        if (ink) bytes[row * stride + (column >> 3)] |= 0x80 >> (column % 8);
      }
    let hex = "";
    for (const byte of bytes) hex += byte.toString(16).padStart(2, "0").toUpperCase();
    out += `^FO0,${top}^GFA,${bytes.length},${bytes.length},${stride},${hex}^FS\n`;
  }
  return `${out}^PQ1^XZ\n`;
}

/** Labels gathered into requests the printer's web server will take: each under `limit` characters. */
export function zplJobs(labels: string[], limit = 5_000_000): string[] {
  const jobs: string[] = [];
  let job = "";
  for (const label of labels) {
    if (label.length > limit) throw Error("sizeError");
    if (job && job.length + label.length > limit) {
      jobs.push(job);
      job = "";
    }
    job += label;
  }
  if (job) jobs.push(job);
  return jobs;
}
