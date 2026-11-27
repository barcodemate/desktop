import test from "node:test";
import assert from "node:assert/strict";
import {
  DesignError, FINE, fill, fitBarcode, labelCount, labelDocument, move, newElement, newLabel, renderLabel, resize, restack, snapLines, tableFrom, unknownFields, validateLabel,
  type BarcodeElement, type Label, type TextElement,
} from "../src/designer/core";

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
  assert.equal(fine[0].code, "fine");
  assert.ok(Number(fine[0].detail) < FINE.linear);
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
