import test from "node:test";
import assert from "node:assert/strict";
import { monochrome,
  DesignError, FINE, RETAIL, fill, freeSpot, fitBarcode, dotsPerMm, labelCount, labelDocument, leastModule, move, printDpi, newElement, newLabel, renderLabel, resize, restack, snapLines, tableFrom, unknownFields, validateLabel,
  type BarcodeElement, type Label, type TextElement,
  standardQuiet, type ShapeElement,
} from "../src/designer/core";
import { bitmapZpl, labelDots, zplJobs } from "../src/designer/zpl";

const barcode = (label: Label) => label.elements.find((e) => e.kind === "barcode") as BarcodeElement;

test("a new label is valid, draws at its real size and has nothing wrong with it", () => {
  const label = newLabel();
  assert.deepEqual(validateLabel(JSON.parse(JSON.stringify(label))), label);
  const { svg, issues } = renderLabel(label);
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="60mm" height="40mm" viewBox="0 0 60 40">/);
  assert.deepEqual(issues, []);
  assert.match(svg, />Product name<\/text>/);
});

test("a barcode is only ever drawn with bars a whole number of printer dots wide", () => {
  for (const dpi of [203, 300, 600])
    for (const width of [20, 31.7, 52, 80, 143.3]) {
      const drawn = fitBarcode({ type: "code128", showText: true }, "MATE-2026-001", dpi, width, 18);
      if (drawn === "tooSmall") { assert.ok(width <= 20, `${dpi} ${width}`); continue; }
      const dots = drawn.module / (25.4 / dpi);
      assert.ok(Math.abs(dots - Math.round(dots)) < 1e-6, `${dpi} dpi, ${width} mm: ${dots} dots`);
      assert.ok(drawn.width <= width + 0.01 && drawn.height <= 18 + 0.01, `${dpi} ${width} fits`);
      // It uses the room it is given: one more dot per module would not fit.
      assert.ok(drawn.width * (Math.round(dots) + 1) / Math.round(dots) > width, `${dpi} ${width} is the largest that fits`);
    }
});

test("making the box wider never makes the barcode smaller, and the height follows the box", () => {
  let last = 0;
  for (let width = 25; width <= 120; width += 2.5) {
    const drawn = fitBarcode({ type: "code128", showText: false }, "ABC-123", 300, width, 15);
    if (drawn === "tooSmall") continue;
    assert.ok(drawn.module >= last);
    last = drawn.module;
    assert.ok(Math.abs(drawn.height - 15) < 0.2, `fills the height at ${width}: ${drawn.height}`);
  }
  assert.ok(last > 0.5);
});

test("two-dimensional codes stay square and inside the box, with their quiet zone", () => {
  for (const [w, h] of [[30, 30], [50, 20], [18, 40]]) {
    const drawn = fitBarcode({ type: "qrcode", showText: true }, "https://barcodemate.com/", 300, w, h);
    assert.notEqual(drawn, "tooSmall");
    if (drawn === "tooSmall") continue;
    assert.ok(Math.abs(drawn.width - drawn.height) < 0.01);
    assert.ok(drawn.width <= Math.min(w, h) + 0.01);
    // 25 modules plus four of quiet zone on each side.
    assert.ok(Math.abs(drawn.width / drawn.module - 33) < 0.01, String(drawn.width / drawn.module));
  }
});

test("a box too small for the barcode says so instead of drawing one that cannot scan", () => {
  const label = newLabel();
  barcode(label).w = 8;
  const { svg, issues } = renderLabel(label);
  assert.deepEqual(issues, [{ id: barcode(label).id, code: "tooSmall" }]);
  assert.match(svg, /stroke-dasharray/);
});

test("a very fine barcode and content the format cannot hold are both reported", () => {
  const label = newLabel();
  label.dpi = 600;
  barcode(label).w = 22;
  const fine = renderLabel(label).issues;
  assert.equal(fine.length, 1);
  assert.equal(fine[0].code, "fineBar");
  assert.ok(Number(fine[0].detail) < FINE.bar);
  assert.equal(fine[0].limit, "0.190");
  const bad = newLabel();
  Object.assign(barcode(bad), { type: "ean13", data: "not digits" });
  const [issue] = renderLabel(bad).issues;
  assert.equal(issue.code, "encode");
  assert.ok(issue.detail);
});

test("columns fill text and barcodes row by row; a name that is no column is left and reported", () => {
  const label = newLabel();
  Object.assign(label, tableFrom([["sku", "name", "name"], ["A-1", "Green tea"], ["B-2", "Black tea", "x"]]));
  assert.deepEqual(label.columns, ["sku", "name", "name 2"]);
  assert.deepEqual(label.rows, [["A-1", "Green tea", ""], ["B-2", "Black tea", "x"]]);
  (label.elements[0] as TextElement).text = "{name} / { sku }\n{nmae}";
  barcode(label).data = "{sku}";
  assert.equal(fill("{name} {sku} {other}", label, 1), "Black tea B-2 {other}");
  // The dollar form is the one the page offers; it must not leave a stray "$".
  assert.equal(fill("${name} ${ sku } ${other} $5 {name}", label, 1), "Black tea B-2 ${other} $5 Black tea");
  assert.deepEqual(unknownFields("${name}${nmae}", label), ["nmae"]);
  assert.deepEqual(unknownFields("{name}{nmae}", label), ["nmae"]);
  const first = renderLabel(label, 0), second = renderLabel(label, 1);
  assert.match(first.svg, />Green tea \/ A-1<\/text>/);
  assert.match(first.svg, />\{nmae\}<\/text>/);
  assert.match(second.svg, />Black tea \/ B-2<\/text>/);
  assert.notEqual(first.svg, second.svg);
  assert.deepEqual(first.issues, [{ id: label.elements[0].id, code: "unknownField", detail: "nmae" }]);
  assert.equal(labelCount(label), 2);
  const document = labelDocument(label);
  assert.equal(document.match(/class="page"/g)!.length, 2);
  assert.match(document, /@page\{size:60mm 40mm;margin:0\}/);
});

test("text is escaped, multi-line and aligned; rotation turns the element inside its box", () => {
  const label = newLabel();
  const text = label.elements[0] as TextElement;
  Object.assign(text, { text: "<b>&\"\nsecond", align: "right", rotation: 90, x: 10, y: 5, w: 8, h: 30 });
  const { svg } = renderLabel(label);
  assert.match(svg, />&lt;b&gt;&amp;&quot;<\/text>/);
  assert.equal(svg.match(/text-anchor="end"/g)!.length, 2);
  // Turned a quarter: the element is 30 wide and 8 tall before it is turned about the box's middle.
  assert.match(svg, /translate\(14 20\) rotate\(90\) translate\(-15 -4\)/);
  assert.match(svg, /<text x="30" /);
});

test("pictures must be ordinary images of a sane size; shapes draw inside their box", () => {
  const label = newLabel();
  const png = "data:image/png;base64,iVBORw0KGgo=";
  label.elements.push(newElement(label, "image", png));
  label.elements.push(newElement(label, "rect"));
  label.elements.push(newElement(label, "line"));
  assert.equal(validateLabel(JSON.parse(JSON.stringify(label))).elements.length, 6);
  const { svg, issues } = renderLabel(label);
  assert.deepEqual(issues, []);
  assert.match(svg, /<image href="data:image\/png;base64,iVBORw0KGgo=" /);
  assert.match(svg, /<rect x="0.2" y="0.2" width="29.6" height="15.6" fill="none"/);
  for (const src of ["data:image/svg+xml;base64,PHN2Zz4=", "https://example.com/a.png", 'data:image/png;base64,AA"/><script>'])
    assert.throws(() => validateLabel({ ...label, elements: [{ ...newElement(label, "image", src) }] }), (e) => e instanceof DesignError && e.code === "imageType");
});

test("anything malformed is refused", () => {
  const label = newLabel();
  const broken: [string, (l: any) => void][] = [
    ["schema", (l) => (l.schema = "other")],
    ["dpi", (l) => (l.dpi = 250)],
    ["width", (l) => (l.width = 5000)],
    ["duplicate id", (l) => (l.elements[1].id = l.elements[0].id)],
    ["kind", (l) => (l.elements[0].kind = "video")],
    ["colour", (l) => (l.elements[0].color = "red")],
    ["format", (l) => (l.elements[1].type = "nope")],
    ["rotation", (l) => (l.elements[0].rotation = 45)],
    ["size", (l) => (l.elements[0].w = NaN)],
    ["row width", (l) => { l.columns = ["a"]; l.rows = [["1", "2"]]; }],
    ["column name", (l) => { l.columns = ["a{"]; l.rows = []; }],
  ];
  for (const [name, breakIt] of broken) {
    const copy = JSON.parse(JSON.stringify(label));
    breakIt(copy);
    assert.throws(() => validateLabel(copy), DesignError, name);
  }
  assert.throws(() => validateLabel({ ...label, elements: Array.from({ length: 61 }, (_, i) => ({ ...label.elements[0], id: `x${i}` })) }), (e) => e instanceof DesignError && e.code === "tooManyElements");
  assert.throws(() => tableFrom([["a"], ...Array.from({ length: 1001 }, () => ["1"])]), (e) => e instanceof DesignError && e.code === "tooManyRows");
});

test("dragging lands on half millimetres, catches on edges and middles, and resizing keeps the far side", () => {
  const label = newLabel();
  const box = { ...label.elements[1] };
  const lines = snapLines(label, box.id);
  assert.ok(lines.x.includes(30) && lines.y.includes(20) && lines.x.includes(4) && lines.x.includes(56));
  // Free: 0.5 mm steps.
  assert.deepEqual(move(box, 1.3, 0.24, null, 1), { x: 5.5, y: 13, w: 52, h: 18, guides: { x: undefined, y: undefined } });
  // The box's middle catches on the label's middle.
  const centred = move({ ...box, x: 10, w: 20 }, 9.4, 0, lines, 1);
  assert.equal(centred.x, 20);
  assert.equal(centred.guides.x, 30);
  // Out of reach of every line, it does not jump.
  assert.equal(move({ ...box, x: 10, w: 7, y: 20, h: 3 }, 2.3, 0, { x: [0, 30, 60], y: [] }, 1).x, 12.5);
  const wider = resize(box, "e", 3.2, 50, null, 1);
  assert.deepEqual([wider.x, wider.y, wider.w, wider.h], [4, 13, 55, 18]);
  const corner = resize(box, "nw", 10, 5, null, 1);
  assert.deepEqual([corner.x, corner.y, corner.w, corner.h], [14, 18, 42, 13]);
  // Dragged past the opposite side, it stops at the smallest size.
  const crushed = resize(box, "w", 500, 0, null, 1);
  assert.deepEqual([crushed.x, crushed.w], [54, 2]);
  const snapped = resize(box, "e", 3.6, 0, { x: [60], y: [] }, 1);
  assert.equal(snapped.w, 56);
  assert.equal(snapped.guides.x, 60);
});

test("one step in the stack passes the nearest element it overlaps, not whatever happens to be next", () => {
  const label = newLabel();
  // A picture over the title only: the barcode and the note lie elsewhere on the label.
  label.elements.push({ ...newElement(label, "image", "data:image/png;base64,iVBORw0KGgo="), x: 10, y: 2, w: 20, h: 8 });
  const order = (l: Label) => l.elements.map((e) => e.kind + (e.kind === "text" ? ":" + e.text.slice(0, 5) : ""));
  assert.deepEqual(order(label), ["text:Produ", "barcode", "text:Batch", "image"]);
  const id = label.elements[3].id;
  const under = restack(label, id, "backward");
  assert.deepEqual(order(under), ["image", "text:Produ", "barcode", "text:Batch"]);
  assert.deepEqual(order(restack(under, id, "forward")), ["text:Produ", "image", "barcode", "text:Batch"]);
  assert.deepEqual(order(restack(under, id, "front")), order(label));
  assert.deepEqual(order(restack(label, id, "back")), order(under));
  // Already there, or overlapping nothing further: at the end it stays, otherwise it goes all the way.
  assert.equal(restack(label, id, "front"), label);
  assert.equal(restack(under, id, "backward"), under);
  assert.deepEqual(order(restack(label, label.elements[2].id, "backward")), ["text:Batch", "text:Produ", "barcode", "image"]);
  assert.equal(restack(label, "nope", "front"), label);
});

test("each kind of code has its own smallest size: bars, squares, and the retail standard", () => {
  assert.deepEqual(leastModule("code128"), { limit: FINE.bar, code: "fineBar" });
  assert.deepEqual(leastModule("pdf417"), { limit: FINE.bar, code: "fineBar" });
  assert.deepEqual(leastModule("qrcode"), { limit: FINE.square, code: "fineModule" });
  assert.deepEqual(leastModule("datamatrix"), { limit: FINE.square, code: "fineModule" });
  for (const type of ["ean13", "ean8", "upca", "upce", "isbn", "ean13composite"]) assert.deepEqual(leastModule(type), { limit: RETAIL.least, code: "belowRetail" }, type);
  for (const type of ["ean14", "itf14", "ean2", "gs1-128"]) assert.equal(leastModule(type).code, "fineBar", type);

  // EAN-13 on a 12 dot head: three dots is 0.25 mm, under the standard's 0.264; four dots is 0.333 and fine.
  const label = newLabel();
  Object.assign(barcode(label), { type: "ean13", data: "5901234123457", x: 0, w: 35, h: 20 });
  const seen = new Map<string, string>();
  for (let w = 20; w <= 60; w += 1) {
    barcode(label).w = w;
    const drawn = fitBarcode(barcode(label), "5901234123457", printDpi(300), w, 20);
    if (drawn === "tooSmall") continue;
    const issues = renderLabel(label).issues;
    seen.set(drawn.module.toFixed(3), issues.map((issue) => `${issue.code} ${issue.detail} ${issue.limit}`).join());
  }
  assert.deepEqual(Object.fromEntries(seen), { "0.167": "belowRetail 0.167 0.264", "0.250": "belowRetail 0.250 0.264", "0.333": "", "0.417": "", "0.500": "" });
  // The same three dots of Code 128 are over its 0.19 and say nothing.
  Object.assign(barcode(label), { type: "code128", data: "AB12", w: 30 });
  assert.deepEqual(renderLabel(label).issues, []);
  // A QR code of 0.169 mm squares is reported as squares, with its own limit.
  Object.assign(barcode(label), { type: "qrcode", data: "https://barcodemate.com/", w: 6, h: 6 });
  const [square] = renderLabel(label).issues;
  assert.deepEqual([square.code, square.limit], ["fineModule", "0.250"]);
});

test("bars are sized and placed on the head's real dots: 8, 12 and 24 to the millimetre", () => {
  assert.deepEqual([203, 300, 600].map((dpi) => dotsPerMm(dpi as 203)), [8, 12, 24]);
  assert.ok(Math.abs(printDpi(300) - 304.8) < 1e-9);
  for (const dpi of [203, 300, 600] as const)
    for (const rotation of [0, 90, 180, 270] as const) {
      const label = newLabel();
      label.dpi = dpi;
      const code = barcode(label);
      // An awkward position and size on purpose.
      Object.assign(code, rotation % 180 ? { x: 21.37, y: 3.13, w: 18.4, h: 33.3, rotation } : { x: 3.13, y: 11.37, w: 53.3, h: 18.4, rotation });
      const { svg, issues } = renderLabel(label);
      assert.deepEqual(issues.filter((issue) => issue.code === "tooSmall" || issue.code === "encode"), [], `${dpi} ${rotation}`);
      const placed = new RegExp(`translate\\(([\\d.]+) ([\\d.]+)\\) rotate\\(${rotation}\\)"><svg width="([\\d.]+)" height="([\\d.]+)"`).exec(svg)!;
      for (const value of placed.slice(1).map(Number)) {
        const inDots = value * dotsPerMm(dpi);
        assert.ok(Math.abs(inDots - Math.round(inDots)) < 1e-3, `${dpi} dpi, ${rotation}°: ${value} mm is ${inDots} dots`);
      }
      const drawn = fitBarcode(code, code.data, printDpi(dpi), rotation % 180 ? code.h : code.w, rotation % 180 ? code.w : code.h);
      assert.notEqual(drawn, "tooSmall");
      if (drawn !== "tooSmall") assert.ok(Math.abs(drawn.module * dotsPerMm(dpi) - Math.round(drawn.module * dotsPerMm(dpi))) < 1e-6);
    }
});

test("a label becomes a Zebra graphic one dot per pixel, and long jobs are split into requests", () => {
  assert.deepEqual(labelDots(60, 40, 300), [720, 480]);
  assert.deepEqual(labelDots(100, 150, 203), [800, 1200]);
  // 10 by 2 dots: the first row black from the third dot to the tenth, the second row white but for a transparent black dot.
  const pixels = new Uint8ClampedArray(10 * 2 * 4).fill(255);
  for (let column = 2; column < 10; column++) pixels.set([0, 0, 0, 255], column * 4);
  pixels.set([0, 0, 0, 0], (10 + 4) * 4);
  assert.equal(bitmapZpl(pixels, 10, 2, 300), "^XA\n^MUD,300,300\n^PW10\n^LL2\n^LS0\n^LT0\n^LH0,0\n^FO0,0^GFA,4,4,2,3FC00000^FS\n^PQ1^XZ\n");
  assert.match(bitmapZpl(pixels, 10, 2, 203), /\^MUD,200,200\n/);
  assert.match(bitmapZpl(pixels, 10, 2, 600), /\^MUD,300,300\n/);
  assert.throws(() => bitmapZpl(pixels, 11, 2, 300));
  // A tall label goes as strips of at most 99,999 bytes.
  const tall = bitmapZpl(new Uint8ClampedArray(2400 * 3600 * 4).fill(255), 2400, 3600, 600);
  const strips = [...tall.matchAll(/\^FO0,(\d+)\^GFA,(\d+),/g)].map((match) => [Number(match[1]), Number(match[2])]);
  assert.equal(strips.length, 11);
  assert.ok(strips.every(([, bytes]) => bytes <= 99999));
  assert.equal(strips.reduce((sum, [, bytes]) => sum + bytes, 0), 300 * 3600);
  assert.deepEqual(strips.map(([top]) => top).slice(0, 3), [0, 333, 666]);

  const one = "^XA\n" + "0".repeat(90) + "^PQ1^XZ\n";
  assert.deepEqual(zplJobs([one, one, one, one, one], 250).map((job) => job.length / one.length), [2, 2, 1]);
  assert.deepEqual(zplJobs([]), []);
  assert.throws(() => zplJobs([one], 50));
});

test("a new element never lands hidden on top of another: a clear spot, or a visible step aside", () => {
  // The starting label is full down the middle, so a second barcode cannot sit clear of everything;
  // it must at least not coincide with the one already there, or adding and deleting it would show nothing.
  const label = newLabel();
  const first = barcode(label);
  const second = newElement(label, "barcode");
  assert.ok(Math.abs(second.x - first.x) >= 1.5 || Math.abs(second.y - first.y) >= 1.5, `${second.x},${second.y} against ${first.x},${first.y}`);
  label.elements.push(second);
  const third = newElement(label, "barcode");
  for (const other of label.elements) assert.ok(Math.abs(third.x - other.x) >= 1.5 || Math.abs(third.y - other.y) >= 1.5);

  // Where there is room, it takes the clear spot nearest the middle and overlaps nothing.
  const roomy: Label = { ...newLabel(), width: 100, height: 100, elements: [] };
  assert.deepEqual(freeSpot(roomy, 20, 10), { x: 40, y: 45 });
  roomy.elements.push({ ...newElement(roomy, "rect"), x: 30, y: 40, w: 40, h: 20 });
  const spot = freeSpot(roomy, 20, 10);
  assert.ok(spot.y + 10 <= 40 || spot.y >= 60 || spot.x + 20 <= 30 || spot.x >= 70, JSON.stringify(spot));
  assert.ok(Math.hypot(spot.x - 40, spot.y - 45) <= 15.01, JSON.stringify(spot));
  // An empty label still gets it dead centre.
  assert.deepEqual(freeSpot({ ...roomy, elements: [] }, 100, 100), { x: 0, y: 0 });
});

test("a line or a rectangle can be dashed, with its own dash, gap and ends; old layouts stay solid", () => {
  const label = newLabel();
  label.elements.push({ ...(newElement(label, "line") as ShapeElement), dash: { length: 2, gap: 1.5, round: false } });
  label.elements.push({ ...(newElement(label, "rect") as ShapeElement), dash: { length: 0.1, gap: 1, round: true } });
  label.elements.push(newElement(label, "line"));
  const clean = validateLabel(JSON.parse(JSON.stringify(label)));
  assert.deepEqual(clean, label);
  assert.equal("dash" in clean.elements[5], false);
  const { svg } = renderLabel(label);
  assert.match(svg, /<line [^>]*stroke-width="0.4" stroke-dasharray="2 1.5"\/>/);
  assert.match(svg, /<rect [^>]*fill="none" [^>]*stroke-dasharray="0.1 1" stroke-linecap="round"\/>/);
  // The solid one says nothing about dashes.
  assert.equal(svg.match(/stroke-dasharray/g)!.length, 2);
  for (const dash of [{ length: 0, gap: 1, round: false }, { length: 2, gap: 0, round: false }, { length: 2, gap: 1 }, { length: "2", gap: 1, round: false }, null, 3])
    assert.throws(() => validateLabel({ ...label, elements: [{ ...newElement(label, "line"), dash }] }), DesignError, JSON.stringify(dash));
});

test("the blank margin round a code can be set; less margin lets the code itself grow in the same box", () => {
  assert.deepEqual(["code128", "ean13", "qrcode", "gs1qrcode", "datamatrix", "pdf417"].map(standardQuiet), [10, 10, 4, 4, 2, 2]);
  const url = "https://barcodemate.com/";
  const standard = fitBarcode({ type: "qrcode", showText: false }, url, printDpi(300), 30, 30);
  const same = fitBarcode({ type: "qrcode", showText: false, quiet: 4 }, url, printDpi(300), 30, 30);
  const none = fitBarcode({ type: "qrcode", showText: false, quiet: 0 }, url, printDpi(300), 30, 30);
  const one = fitBarcode({ type: "qrcode", showText: false, quiet: 1 }, url, printDpi(300), 30, 30);
  if (standard === "tooSmall" || same === "tooSmall" || none === "tooSmall" || one === "tooSmall") return assert.fail("fits");
  assert.equal(same.width, standard.width);
  // 25 squares and the margin on both sides.
  assert.ok(Math.abs(standard.width / standard.module - 33) < 1e-6);
  assert.ok(Math.abs(one.width / one.module - 27) < 1e-6);
  assert.ok(Math.abs(none.width / none.module - 25) < 1e-6);
  assert.ok(none.module > standard.module, `${none.module} > ${standard.module}`);
  assert.ok(none.module >= one.module && one.module >= standard.module);
  // A linear code likewise: its margin is at the sides.
  const wide = fitBarcode({ type: "code128", showText: false }, "AB12", printDpi(300), 20, 10);
  const tight = fitBarcode({ type: "code128", showText: false, quiet: 0 }, "AB12", printDpi(300), 20, 10);
  if (wide === "tooSmall" || tight === "tooSmall") return assert.fail("fits");
  assert.ok(tight.module > wide.module);

  const label = newLabel();
  Object.assign(barcode(label), { quiet: 1 });
  assert.equal((validateLabel(JSON.parse(JSON.stringify(label))).elements[1] as BarcodeElement).quiet, 1);
  for (const quiet of [-1, 21, 1.5, "2", null]) assert.throws(() => validateLabel({ ...label, elements: [{ ...barcode(label), quiet }] }), DesignError, String(quiet));
});

test("a picture becomes printer dots: light colours survive as scattered dots, or are cut at a chosen darkness", () => {
  const width = 40, height = 40, flat = (r: number, g: number, b: number, a = 255) => Uint8Array.from({ length: width * height * 4 }, (_, i) => [r, g, b, a][i % 4]);
  const share = (ink: Uint8Array) => ink.reduce((sum, dot) => sum + dot, 0) / ink.length;
  // A light blue, like a folder icon: lighter than the middle, so a plain cut drops all of it.
  const blue = flat(90, 170, 235);
  assert.equal(share(monochrome(blue, width, height, "threshold")), 0);
  assert.equal(share(monochrome(blue, width, height, "threshold", 200)), 1);
  const scattered = share(monochrome(blue, width, height, "dither"));
  assert.ok(Math.abs(scattered - (1 - 153.4 / 255)) < 0.03, `about two dots in five, got ${scattered}`);
  // Black stays solid, white stays clear, and see-through counts as paper.
  assert.equal(share(monochrome(flat(0, 0, 0), width, height, "dither")), 1);
  assert.equal(share(monochrome(flat(255, 255, 255), width, height, "dither")), 0);
  assert.equal(share(monochrome(flat(0, 0, 0, 0), width, height, "dither")), 0);
  assert.equal(share(monochrome(flat(0, 0, 0, 0), width, height, "threshold", 254)), 0);

  // Lettering stays clean: the soft grey edge of a black stroke is cut, not scattered,
  // while a light patch away from it is still shaded. Twice the same picture gives twice the same dots.
  const page = new Uint8Array(60 * 20 * 4).fill(255);
  const paint = (x: number, value: number) => { for (let y = 0; y < 20; y++) page.set([value, value, value, 255], (y * 60 + x) * 4); };
  for (let x = 10; x < 14; x++) paint(x, 0);
  paint(9, 150); paint(14, 150); paint(8, 215); paint(15, 215);
  for (let x = 35; x < 55; x++) paint(x, 150);
  const dots = monochrome(page, 60, 20, "dither");
  const column = (x: number) => Array.from({ length: 20 }, (_, y) => dots[y * 60 + x]).reduce((sum, dot) => sum + dot, 0);
  assert.deepEqual([8, 9, 10, 13, 14, 15].map(column), [0, 0, 20, 20, 0, 0], "the stroke is exactly its own four dots wide");
  const patch = Array.from({ length: 20 }, (_, i) => column(35 + i)).reduce((sum, n) => sum + n, 0) / 400;
  assert.ok(patch > 0.3 && patch < 0.5, `the light patch is shaded, got ${patch}`);
  assert.equal(column(25), 0, "clean paper stays clean");
  assert.deepEqual(monochrome(page, 60, 20, "dither"), dots);

  // The choice is kept in a backup; a nonsense one is refused; the usual one is not written out.
  const label = newLabel();
  label.elements.push({ ...newElement(label, "image", "data:image/png;base64,AAAA"), tone: "threshold", cut: 200 } as never);
  const back = validateLabel(JSON.parse(JSON.stringify(label)));
  assert.deepEqual([(back.elements.at(-1) as never as { tone: string }).tone, (back.elements.at(-1) as never as { cut: number }).cut], ["threshold", 200]);
  assert.throws(() => validateLabel({ ...label, elements: [{ ...label.elements.at(-1)!, tone: "sepia" }] }));
  assert.throws(() => validateLabel({ ...label, elements: [{ ...label.elements.at(-1)!, cut: 999 }] }));
  // A dotted picture is drawn dot for dot, starting on a dot.
  const drawn = renderLabel(back, 0, { [back.elements.at(-1)!.id]: "data:image/png;base64,BBBB" }).svg;
  assert.match(drawn, /image-rendering:pixelated/);
  assert.match(drawn, /href="data:image\/png;base64,BBBB"/);
});

test("the designer speaks every language the app does, with the same placeholders", async () => {
  const { designMessages, designText } = await import("../src/designer/i18n");
  const { readFileSync } = await import("node:fs");
  // The app's own list, the same 24 as the website's: this repository is built on its own.
  const site = (JSON.parse(readFileSync(new URL("../src/i18n/languages.json", import.meta.url), "utf8")) as { code: string }[]).map((language) => language.code);
  assert.deepEqual(Object.keys(designMessages).sort(), [...site].sort());
  const keys = Object.keys(designMessages.en);
  const tokens = (text: string) => (text.match(/\{detail\}|\{limit\}|\$\{[^}]*\}/g) ?? []).sort().join(" ");
  for (const [code, words] of Object.entries(designMessages)) {
    assert.deepEqual(Object.keys(words), keys, code);
    for (const key of keys) {
      const value = (words as Record<string, string>)[key];
      assert.ok(value.trim(), `${code}/${key} is empty`);
      assert.equal(tokens(value), tokens((designMessages.en as Record<string, string>)[key]), `${code}/${key}`);
    }
  }
  // A filled-in sentence keeps its values, whatever order the language puts them in.
  for (const code of ["fr", "ar", "ja", "bn", "tr"]) {
    const sentence = designText(code, "sentOne", "3", "12");
    assert.ok(sentence.includes("3") && sentence.includes("12") && !sentence.includes("{"), `${code}: ${sentence}`);
  }
});

test("a label handed over by its paper keeps the starter elements inside it and is named after the stock", async () => {
  const { labelOnPaper, paperPrefix, validateLabel, DesignError } = await import("../src/designer/core");
  const label = labelOnPaper(54, 25.4, 300, "Dymo 30336");
  assert.equal(label.name, "Dymo 30336 · 54 × 25.4 mm - ");
  assert.equal(paperPrefix(60, 40), "60 × 40 mm - ");
  assert.equal(label.elements.length, 3);
  for (const e of label.elements) assert.ok(e.x >= 0 && e.y >= 0 && e.x + e.w <= 54 + 1e-9 && e.y + e.h <= 25.4 + 1e-9);
  assert.equal(labelOnPaper(50, 30, 1234).dpi, 300);
  assert.equal(labelOnPaper(50, 30, 203).dpi, 203);
  assert.doesNotThrow(() => validateLabel(labelOnPaper(215.9, 279.4, 300, "x".repeat(500))));
  for (const [w, h] of [[9999, 10], [5, 30], [NaN, 30]]) assert.throws(() => labelOnPaper(w, h, 300), DesignError);
});
