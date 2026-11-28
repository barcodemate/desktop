import test from "node:test";
import assert from "node:assert/strict";
import {
  newShopify,
  parseImport,
  presets,
  renderWarehouse,
  validateProject,
  WarehouseError,
} from "../src/warehouse/core";
import { stocks } from "../src/warehouse/stock";
import {
  applyQuantities,
  importShopifyProducts,
  isShopifyProducts,
  shopifySample,
  shopifyTable,
} from "../src/retail/shopify";
import { guessMapping } from "../src/retail/model";

// The column order of a real Shopify product export.
const header =
  "Handle,Title,Body (HTML),Vendor,Product Category,Type,Tags,Published,Option1 Name,Option1 Value,Option2 Name,Option2 Value,Option3 Name,Option3 Value,Variant SKU,Variant Grams,Variant Inventory Tracker,Variant Inventory Policy,Variant Fulfillment Service,Variant Price,Variant Compare At Price,Variant Requires Shipping,Variant Taxable,Variant Barcode,Image Src,Image Position,Status";
const row = (cells: Record<string, string>) =>
  header
    .split(",")
    .map((name) => {
      const value = cells[name] ?? "";
      return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    })
    .join(",");
const exported = [
  header,
  row({ Handle: "tee", Title: "Classic tee", "Body (HTML)": "<p>Soft, \"heavy\" cotton,\nmade here</p>", "Option1 Name": "Color", "Option1 Value": "Black", "Option2 Name": "Size", "Option2 Value": "S", "Variant SKU": "TEE-BLK-S", "Variant Price": "24.00", "Variant Compare At Price": "30.00", "Variant Barcode": "012345678905", "Image Src": "https://example.test/1.jpg" }),
  row({ Handle: "tee", "Option1 Value": "Black", "Option2 Value": "M", "Variant SKU": "TEE-BLK-M", "Variant Price": "24.00", "Variant Compare At Price": "24.00" }),
  row({ Handle: "tee", "Image Src": "https://example.test/2.jpg", "Image Position": "2" }),
  row({ Handle: "ring", Title: "Silver ring", "Option1 Name": "Title", "Option1 Value": "Default Title", "Variant SKU": "0042", "Variant Price": "48", "Variant Barcode": "5901234123457" }),
  row({ Handle: "card", Title: "Gift card", "Option1 Name": "Title", "Option1 Value": "Default Title", "Variant Price": "10.00" }),
].join("\n");

test("a Shopify product export is recognised and read variant by variant", () => {
  const table = shopifyTable("﻿" + exported)!;
  assert.ok(isShopifyProducts(table[0]));
  // Descriptions and images are dropped before the table reaches the editor.
  assert.ok(!table[0].includes("Body (HTML)"));
  const { items, skipped, duplicates } = importShopifyProducts(table);
  assert.equal(items.length, 3);
  assert.equal(skipped, 1);
  assert.deepEqual(duplicates, []);
  const [small, medium, ring] = items;
  assert.equal(small.name, "Classic tee");
  assert.equal(small.code, "012345678905");
  assert.equal(small.location, "TEE-BLK-S");
  assert.equal(small.retail!.unit, "Black / S");
  assert.equal(small.retail!.price, "24.00");
  assert.equal(small.retail!.originalPrice, "30.00");
  // Later variant rows have no title; a compare-at price equal to the price is not a sale.
  assert.equal(medium.name, "Classic tee");
  assert.equal(medium.code, "TEE-BLK-M");
  assert.equal(medium.retail!.unit, "Black / M");
  assert.equal(medium.retail!.originalPrice, "");
  // "Default Title" is Shopify's placeholder for a product without options.
  assert.equal(ring.retail!.unit, "");
  assert.equal(ring.location, "0042");
  assert.equal(ring.code, "5901234123457");
  assert.equal(importShopifyProducts(table, "sku").items[0].code, "TEE-BLK-S");
});

test("other tables are left to the ordinary column mapping", () => {
  assert.equal(shopifyTable("name,code,price\nTea,000123,8.50"), null);
  assert.equal(shopifyTable("Handle,Title\ntee,Classic tee"), null);
  assert.equal(guessMapping(["name", "code", "price"]).code, 1);
});

test("shared codes are reported and an oversized catalogue is refused with its own message", () => {
  const twice = importShopifyProducts(
    parseImport("Handle,Title,Variant SKU,Variant Barcode\na,A,S1,111\nb,B,S2,111"),
  );
  assert.deepEqual(twice.duplicates, ["111"]);
  const many =
    "Handle,Title,Variant SKU\n" +
    Array.from({ length: 1001 }, (_, i) => `h${i},T${i},S${i}`).join("\n");
  assert.throws(
    () => importShopifyProducts(shopifyTable(many)!),
    (e: unknown) => e instanceof WarehouseError && e.key === "shopifyTooMany",
  );
});

test("order quantities select matching products by SKU or barcode and zero the rest", () => {
  const { items } = importShopifyProducts(shopifyTable(exported)!);
  const before = JSON.stringify(items);
  const order = applyQuantities(
    items,
    parseImport("SKU,Barcode,Supplier SKU,Quantity,Cost,Tax\ntee-blk-s,,V-1,12,4.00,0\n,5901234123457,V-9,3,9.00,0\nNOPE,,,5,1,0"),
  );
  assert.equal(JSON.stringify(items), before);
  assert.deepEqual(order.items.map((i) => [i.copies, i.retail!.selected]), [[12, true], [0, false], [3, true]]);
  assert.equal(order.matched, 2);
  assert.equal(order.labels, 15);
  assert.deepEqual(order.missing, ["NOPE"]);
  // Two pasted columns without a header; repeated lines add up; leading zeros stay.
  const pasted = applyQuantities(items, parseImport("TEE-BLK-M\t2\n0042\t1\nTEE-BLK-M\t4"));
  assert.deepEqual(pasted.items.map((i) => i.copies), [0, 6, 1]);
  assert.deepEqual(pasted.missing, []);
  // A line that names both the SKU and the barcode of one variant counts once.
  const both = applyQuantities(items, parseImport("SKU,Barcode,Quantity\nTEE-BLK-S,012345678905,7"));
  assert.deepEqual(both.items.map((i) => i.copies), [7, 0, 0]);
  assert.equal(both.labels, 7);
  for (const bad of ["TEE-BLK-S\tmany", "TEE-BLK-S\t1.5", "\t3"])
    assert.throws(() => applyQuantities(items, parseImport(bad)), (e: unknown) => e instanceof WarehouseError && e.key === "shopifyQuantityError");
  assert.throws(() => applyQuantities(items, parseImport("TEE-BLK-S\t900\nTEE-BLK-M\t900")), (e: unknown) => e instanceof WarehouseError && e.key === "limit");
});

// Stock too narrow for the sample's nine-character Code 128 at a scannable bar
// width, or too short for a name, a price and a barcode. These stay in the
// list: a shorter code or a QR code fits, and the page points to free layout.
const TOO_SMALL: string[] = [
  "roll-3",
  "avery-5167",
  "avery-l7651",
  "dk-1221",
  "dymo-30327",
  "dymo-30332",
  "dymo-30346",
  "dymo-30347",
  "inch-32x25",
  "inch-38x25",
  "mm-40x30",
];
test("the Shopify starting list prints on every named stock that has room for it", () => {
  const p = newShopify();
  assert.equal(validateProject(p).schema, "barcodemate-retail-1");
  const { items } = importShopifyProducts(shopifyTable(shopifySample)!);
  assert.equal(items.length, 4);
  p.lists.sku = items;
  const failed: string[] = [];
  for (const { key, name, paper } of stocks) {
    p.paper = { ...paper };
    p.stock = key;
    const sheet = paper.medium === "sheet";
    for (const printer of sheet ? (["office"] as const) : (["thermal", "zebra"] as const)) {
      p.printer = printer;
      for (const dpi of printer === "zebra" ? [203, 300] : [300]) {
        p.dpi = dpi;
        try {
          const r = renderWarehouse(validateProject(p), 0, false);
          assert.equal(r.total, 4, `${name} ${printer} ${dpi}`);
          assert.match(r.html, /Classic tee/);
        } catch (e) {
          if (!(e instanceof WarehouseError) || e.key !== "barcodeError") throw e;
          if (!failed.includes(key)) failed.push(key);
        }
      }
    }
  }
  assert.deepEqual(failed.sort(), [...TOO_SMALL].sort());
});
