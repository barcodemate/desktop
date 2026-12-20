import test from "node:test";
import assert from "node:assert/strict";
import {
  catalog,
  newProject,
  defaultDesign,
  validateProject,
  validateDesign,
  validateLayout,
  safeName,
  rowFrom,
} from "../src/core/model";
import { encode, checkDigit } from "../src/core/barcode";
import {
  parseTable,
  mapRows,
  suggestType,
  sequence,
  labelPages,
  labelSheets,
  labelDocument,
} from "../src/core/batch";
import { wifi, vcard, gs1 } from "../src/core/assistants";
import { diagnostic } from "../src/i18n";

test("108 format samples encode with finite physical dimensions", () => {
  for (const type of catalog) {
    const r = encode({ ...defaultDesign(), type: type.id, data: type.sample });
    assert.ok(r.widthMm > 0 && r.heightMm > 0, type.id);
    assert.match(r.svg, /<svg/);
    assert.ok(!r.svg.includes("NaN"), type.id);
  }
  assert.equal(catalog.length, 108);
});
test("a transparent background draws no backing rectangle, and only when asked", () => {
  const opaque = encode(defaultDesign());
  assert.match(opaque.svg, /<rect width="100%" height="100%" fill="#ffffff"/);
  const clear = encode({ ...defaultDesign(), transparent: true });
  assert.ok(!/<rect[^>]*width="100%"/.test(clear.svg));
  assert.ok(!clear.svg.toLowerCase().includes("#ffffff"));
  assert.equal(clear.width, opaque.width);
  assert.equal(clear.height, opaque.height);
  assert.ok(clear.warnings.some((w) => w.startsWith("Transparent background.")));
  assert.ok(!opaque.warnings.some((w) => w.startsWith("Transparent background.")));
  // A project saved by an earlier version has no such field and stays valid.
  const saved = defaultDesign();
  assert.equal("transparent" in saved, false);
  assert.doesNotThrow(() => validateDesign(saved));
  assert.throws(() => validateDesign({ ...saved, transparent: "yes" as never }));
});
test("retail check digits are validated without losing leading zeros", () => {
  assert.equal(checkDigit("01234567890"), "5");
  assert.equal(
    encode({ ...defaultDesign(), type: "upca", data: "01234567890" }).data,
    "012345678905",
  );
  assert.throws(
    () => encode({ ...defaultDesign(), type: "upca", data: "012345678904" }),
    /Check digit/,
  );
});
test("long integer sequences remain exact with prefix, padding and descending steps", () => {
  assert.deepEqual(
    sequence("9007199254740993", 3, "1", "A-", "-Z", 18).map((r) => r.data),
    [
      "A-009007199254740993-Z",
      "A-009007199254740994-Z",
      "A-009007199254740995-Z",
    ],
  );
  assert.deepEqual(
    sequence("2", 3, "-2", "", "", 3).map((r) => r.data),
    ["002", "000", "-002"],
  );
  assert.throws(() => sequence("1", 2, "0", "", "", 0), /zero/);
  assert.throws(() => sequence("1", 2.5, "1", "", "", 0), /whole/);
  const random = sequence("1", 100, "1", "", "", 0, true);
  assert.equal(new Set(random.map((r) => r.data)).size, 100);
});
test("CSV mapping preserves text, quoted commas, multiline values and quantities", () => {
  const table = parseTable(
    '\uFEFFcode,title,count\r\n0000123,"Tea, green",2\r\n0000456,"A\nB",1',
  );
  const rows = mapRows(table, {
    data: 0,
    name: 1,
    quantity: 2,
    type: -1,
    captionAbove: -1,
    captionBelow: -1,
  });
  assert.equal(rows[0].data, "0000123");
  assert.equal(rows[0].name, "Tea, green");
  assert.equal(rows[0].quantity, 2);
  assert.equal(rows[1].name, "A\nB");
  assert.throws(
    () =>
      mapRows(
        [
          ["code", "q"],
          ["a", "1.5"],
        ],
        {
          data: 0,
          name: -1,
          quantity: 1,
          type: -1,
          captionAbove: -1,
          captionBelow: -1,
        },
      ),
    /quantity/,
  );
});
test("a uniform column of digits names its retail format, and stays quiet when it cannot", () => {
  const ean = ["5901234123457", "4006381333931"];
  assert.deepEqual(suggestType(ean, "code128", catalog), {
    id: "ean13",
    length: 13,
  });
  // Blanks are not data, and padding never changes the reading.
  assert.deepEqual(suggestType(["  5901234123457  ", "", "4006381333931"], "code128", catalog), {
    id: "ean13",
    length: 13,
  });
  // A complete code outranks one of a different format missing its check
  // digit: twelve digits is a UPC-A far more often than a headless EAN-13.
  assert.equal(suggestType(["012345678905"], "code128", catalog)?.id, "upca");
  assert.equal(suggestType(["01234567890"], "code128", catalog)?.id, "upca");
  assert.equal(suggestType(["12345670"], "code128", catalog)?.id, "ean8");
  // Nothing to say: already set to it, not all digits, uneven lengths, no
  // format claims that width, or an empty column.
  assert.equal(suggestType(ean, "ean13", catalog), null);
  assert.equal(suggestType(["5901234123457", "MATE-2026-001"], "code128", catalog), null);
  assert.equal(suggestType(["5901234123457", "590123412345"], "code128", catalog), null);
  assert.equal(suggestType(["123456789012345678"], "code128", catalog), null);
  assert.equal(suggestType(["", "   "], "code128", catalog), null);
  assert.equal(suggestType([], "code128", catalog), null);
  // Every suggestion is a real format that accepts data of that width, so the
  // switch it offers cannot land the project on something invalid.
  for (const digits of [7, 8, 11, 12, 13]) {
    const match = suggestType(["1".repeat(digits)], "code128", catalog);
    const type = catalog.find((t) => t.id === match!.id)!;
    assert([type.digits - 1, type.digits].includes(digits), String(digits));
  }
});
test("default label layout fits real barcode and labels preserve quantities and skipped positions", () => {
  const p = newProject();
  assert.equal(labelPages(p).length, 1);
  p.rows = [rowFrom("ABC", "", 22)];
  p.layout.start = 1;
  const pages = labelPages(p);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].match(/class="label"/g)?.length, 20);
  assert.equal(pages[1].match(/class="label"/g)?.length, 2);
  assert.ok(labelDocument(p).includes("@page{size:210mm 297mm"));
});
test("captions shrink, then shorten, to fit their label; the barcode keeps its size and nothing is blocked", () => {
  const p = newProject();
  const text = (svg: string) => [...svg.matchAll(/<text [^>]*font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/g)];
  const bars = (svg: string) => /<g transform="translate\([\d.]+ [\d.]+\)">(.*?)<\/g>/s.exec(svg)?.[1];
  // A short caption: as designed, no note.
  p.design.captionBelow = "Tea";
  const plain = labelSheets(p);
  assert.deepEqual(plain.notes, []);
  assert.ok(!plain.pages[0].includes("data-caption"));
  // Longer: drawn smaller, and said so, at the page it is on.
  p.design.captionBelow = "Organic green tea from the spring harvest, keep dry and away from sunlight; best before the date on the lid";
  const smaller = labelSheets(p);
  assert.equal(smaller.notes.length, 1);
  assert.equal(smaller.notes[0].cut, false);
  assert.ok(smaller.notes[0].size < p.design.textSize && smaller.notes[0].size >= 6);
  assert.ok(smaller.pages[0].includes('data-caption="smaller"'));
  // Far too long: the smallest size, the lines that fit, the last ending in "…"; still printed.
  p.design.captionBelow = "Organic green tea from the spring harvest. ".repeat(4).trim();
  const cut = labelSheets(p);
  assert.equal(cut.notes[0].cut, true);
  assert.equal(cut.notes[0].size, 6);
  assert.ok(cut.pages[0].includes('data-caption="cut"'));
  const lines = text(cut.pages[0].split('class="label"')[1]);
  assert.ok(lines.at(-1)![2].endsWith("…"));
  // The barcode drawn the same in all three.
  const first = (r: { pages: string[] }) => bars(r.pages[0].split('class="label"')[1]);
  assert.equal(first(smaller), first(plain));
  assert.equal(first(cut), first(plain));
});
test("oversized labels, invalid quantities and malformed projects fail without silent resizing", () => {
  const p = newProject();
  p.layout.width = 100;
  assert.throws(() => validateLayout(p.layout), /beyond/);
  p.layout = { ...newProject().layout, width: 10 };
  assert.throws(() => labelPages(p), /larger/);
  const bad = newProject();
  bad.rows = [rowFrom("ABC", "", 0)];
  assert.throws(() => validateProject(bad), /Invalid batch/);
  assert.throws(() => validateProject({ schema: 7 }), /Unsupported/);
  assert.throws(() => encode({ ...defaultDesign(), foreground: "red" }), /RGB/);
});
test("rotation swaps dimensions and captions escape markup", () => {
  const d = defaultDesign(),
    a = encode(d),
    b = encode({ ...d, rotation: 90 });
  assert.equal(a.widthMm, b.heightMm);
  assert.equal(a.heightMm, b.widthMm);
  const c = encode({ ...d, captionAbove: "<script>alert(1)</script>" });
  assert.ok(c.heightMm > a.heightMm);
  assert.ok(!c.svg.includes("<script>"));
  assert.match(c.svg, /&lt;script&gt;/);
});
test("captions keep typed line breaks and wrap to the barcode's width", async () => {
  const { captionLines } = await import("../src/core/barcode");
  const d = defaultDesign(),
    lines = (svg: string) => [...svg.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  // One short line: drawn as before, at the same height.
  const one = encode({ ...d, captionBelow: "Tea" });
  assert.deepEqual(lines(one.svg).slice(-1), ["Tea"]);
  // Typed line breaks are kept; each line adds one line's height.
  const two = encode({ ...d, captionBelow: "Tea\nA-100" });
  assert.deepEqual(lines(two.svg).slice(-2), ["Tea", "A-100"]);
  assert.ok(two.heightMm > one.heightMm);
  // A long caption wraps at spaces, Chinese between characters, and nothing passes the barcode's edge.
  const long = "Organic green tea from the spring harvest, keep dry and away from sunlight";
  const wrapped = encode({ ...d, captionBelow: long });
  assert.ok(lines(wrapped.svg).length > lines(one.svg).length, "wrapped into several lines");
  assert.equal(lines(wrapped.svg).slice(lines(one.svg).length - 1).join(" "), long);
  assert.deepEqual(captionLines("有机绿茶春季采摘请于阴凉干燥处保存", 10, 45), ["有机绿茶", "春季采摘", "请于阴凉", "干燥处保", "存"]);
  assert.deepEqual(captionLines("ABCDEFGHIJ", 10, 30), ["ABCDE", "FGHIJ"]);
  assert.deepEqual(captionLines("one two\n\nthree", 10, 1000), ["one two", "", "three"]);
});
test("GS1, Wi-Fi and contact assistants escape structural data", () => {
  assert.equal(
    gs1("0950600013435", "LOT1", "271231", "SER1"),
    "(01)09506000134352(17)271231(10)LOT1(21)SER1",
  );
  assert.match(wifi("A;B", "pass:word"), /S:A\\;B;P:pass\\:word/);
  assert.match(vcard("A;B", "", "", "", ""), /FN:A\\;B/);
  assert.throws(() => gs1("bad", "", "", ""), /GTIN/);
});
test("filenames are portable and cannot escape export folders", () => {
  assert.ok(!safeName("../CON").startsWith("."));
  assert.ok(!safeName("x/y\\z:thing").includes("/"));
  assert.equal(safeName("NUL"), "_NUL");
});
test("a barcode too large for its label says by how much and which setting to change", () => {
  const fails = (change: (p: ReturnType<typeof newProject>) => void) => {
    const p = newProject();
    change(p);
    try {
      labelSheets(p);
    } catch (e) {
      return (e as Error).message;
    }
    assert.fail("expected the label not to fit");
  };
  // The default label is 63.5 × 38.1 mm and keeps 1 mm clear on each side.
  const wide = fails((p) => (p.design.module = 1));
  assert.match(wide, /^“.+” is [\d.]+ mm wide, but a 63\.5 mm wide label has room for 61\.5 mm\. Lower Module width to make the barcode narrower, or set a larger Label width\.$/);
  const tall = fails((p) => (p.design.height = 60));
  assert.match(tall, /^“.+” is [\d.]+ mm tall, but a 38\.1 mm tall label has room for 36\.1 mm\. Lower Bar height to make the barcode shorter, or set a larger Label height\.$/);
  // Turned a quarter, the bars run up the label: Module width now sets its height.
  const turned = fails((p) => {
    p.design.module = 0.6;
    p.design.rotation = 90;
  });
  assert.match(turned, /tall, .* Lower Module width to make the barcode shorter/);
  // A 2D code has no Bar height to offer.
  const square = fails((p) => {
    p.design.type = "qrcode";
    p.design.data = "https://example.com/" + "x".repeat(60);
    p.design.module = 2;
  });
  assert.match(square, /^“.+” is [\d.]+ × [\d.]+ mm, but a 63\.5 × 38\.1 mm label has room for 61\.5 × 36\.1 mm\. Lower Module width, or choose a larger label\.$/);
  // Every one of them is translated, numbers kept.
  for (const message of [wide, tall, turned, square]) {
    const zh = diagnostic("zh-Hans", message);
    assert.notEqual(zh, message);
    assert.ok(zh.includes("61.5") || zh.includes("36.1"), zh);
  }
});
