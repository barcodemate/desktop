import { dotsPerMm, toneOf, CUT, monochrome, type ImageElement, type Dpi, type Label } from "./core";

/**
 * Each picture as the printer will lay it down: black or white, one pixel per dot.
 * The preview, the files and the print job all use these, so what is seen is what prints.
 */
const dotted = new Map<string, Promise<string>>();
function inkPicture(element: ImageElement, dpi: Dpi): Promise<string> {
  const turned = element.rotation === 90 || element.rotation === 270, dots = dotsPerMm(dpi);
  const width = Math.max(1, Math.round((turned ? element.h : element.w) * dots)), height = Math.max(1, Math.round((turned ? element.w : element.h) * dots));
  const tone = toneOf(element), cut = element.cut ?? CUT.usual;
  const key = [width, height, tone, tone === "threshold" ? cut : "", element.src].join("|");
  let made = dotted.get(key);
  if (!made) {
    made = (async () => {
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(Error("image"));
        image.src = element.src;
      });
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, width, height);
      context.imageSmoothingQuality = "high";
      // Fitted inside its box and centred, as the picture itself is drawn.
      const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
      const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
      context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
      const pixels = context.getImageData(0, 0, width, height);
      // An enlarged picture has wider soft edges, so the clean cut around lettering reaches further.
      const ink = monochrome(pixels.data, width, height, tone as "dither" | "threshold", cut, Math.min(12, Math.max(2, Math.ceil(scale * 2))));
      for (let i = 0; i < ink.length; i++) {
        const value = ink[i] ? 0 : 255;
        pixels.data[i * 4] = pixels.data[i * 4 + 1] = pixels.data[i * 4 + 2] = value;
        pixels.data[i * 4 + 3] = 255;
      }
      context.putImageData(pixels, 0, 0);
      return canvas.toDataURL("image/png");
    })();
    if (dotted.size > 200) dotted.clear();
    dotted.set(key, made);
    made.catch(() => dotted.delete(key));
  }
  return made;
}
export async function inkPictures(label: Label): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(label.elements.map(async (element) => {
    if (element.kind !== "image" || toneOf(element) === "original") return;
    try {
      out[element.id] = await inkPicture(element, label.dpi);
    } catch { /* A picture that cannot be read is drawn as it is. */ }
  }));
  return out;
}

