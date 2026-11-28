import Papa from "papaparse";
import type { Item } from "../warehouse/core";
import { bad } from "../warehouse/errors";
import { cleanRetail, parsePrice, retailItem } from "./model";

export const SHOPIFY_STORE = "barcodemate.shopify.v1";

const norm = (s: string) =>
  (s ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_\-]/g, "");
const column = (header: string[], ...names: string[]) =>
  header.findIndex((cell) => names.includes(norm(cell)));

// A Shopify product export always has a Handle column and one row per variant.
export function isShopifyProducts(header: string[]) {
  return (
    column(header, "handle") >= 0 &&
    (column(header, "variantsku") >= 0 || column(header, "variantbarcode") >= 0)
  );
}

export const shopifySample =
  "Handle,Title,Option1 Name,Option1 Value,Option2 Name,Option2 Value,Variant SKU,Variant Price,Variant Compare At Price,Variant Barcode\n" +
  "classic-tee,Classic tee,Color,Black,Size,S,TEE-BLK-S,24.00,,\n" +
  "classic-tee,,,Black,,M,TEE-BLK-M,24.00,,\n" +
  "classic-tee,,,Black,,L,TEE-BLK-L,24.00,,\n" +
  "silver-ring,Silver ring,Title,Default Title,,,RING-01,48.00,60.00,5901234123457\n";

// A product export is far larger than the lists the editor accepts by hand: it
// has a long description per product and a row per image. Read it separately
// and keep only its variant columns.
export function shopifyTable(input: string): string[][] | null {
  const first = input.slice(0, 4000).replace(/^\uFEFF/, "").split(/\r?\n/)[0];
  if (!/(^|[,;\t])"?Handle"?([,;\t]|$)/i.test(first)) return null;
  if (input.length > 20_000_000) bad("importError");
  const parsed = Papa.parse<string[]>(input.replace(/^\uFEFF/, ""), {
    skipEmptyLines: "greedy",
  });
  const header = parsed.data[0] ?? [];
  if (!isShopifyProducts(header)) return null;
  const keep = header
    .map((cell, index) => ({ cell: norm(cell), index }))
    .filter(({ cell }) =>
      /^(handle|title|option[123]value|variantsku|variantbarcode|variantprice|variantcompareatprice)$/.test(
        cell,
      ),
    )
    .map(({ index }) => index);
  return parsed.data.map((row) => keep.map((index) => row[index] ?? ""));
}

export type ShopifyImport = {
  items: Item[];
  // Variants that have neither a barcode nor a SKU cannot be scanned.
  skipped: number;
  // Codes that more than one variant would print.
  duplicates: string[];
};

// The product title is only on the first row of each product; later rows of the
// same Handle are its other variants (or extra images, which carry no variant).
export function importShopifyProducts(
  table: string[][],
  source: "barcode" | "sku" = "barcode",
): ShopifyImport {
  const header = table[0] ?? [];
  if (!isShopifyProducts(header)) bad("importError");
  const at = {
    handle: column(header, "handle"),
    title: column(header, "title"),
    sku: column(header, "variantsku"),
    barcode: column(header, "variantbarcode"),
    price: column(header, "variantprice"),
    compare: column(header, "variantcompareatprice"),
    options: [1, 2, 3].map((n) => column(header, `option${n}value`)),
  };
  const titles = new Map<string, string>();
  const items: Item[] = [];
  let skipped = 0;
  table.slice(1).forEach((cells, index) => {
    const cell = (i: number) => (i < 0 ? "" : (cells[i] ?? "").trim());
    const handle = cell(at.handle);
    if (cell(at.title)) titles.set(handle, cell(at.title));
    const sku = cell(at.sku),
      barcode = cell(at.barcode),
      options = at.options
        .map(cell)
        .filter((value) => value && value !== "Default Title");
    // Extra image rows repeat the handle and nothing else.
    if (!sku && !barcode && !cell(at.price) && !options.length) return;
    const code = source === "sku" ? sku || barcode : barcode || sku;
    if (!code) {
      skipped++;
      return;
    }
    let price = "",
      originalPrice = "";
    try {
      price = parsePrice(cell(at.price));
      originalPrice = parsePrice(cell(at.compare));
    } catch {
      bad("retailPriceError", String(index + 2));
    }
    // Shopify keeps a compare-at price even when it is not above the price.
    if (!price || !originalPrice || Number(originalPrice) <= Number(price))
      originalPrice = "";
    const item = retailItem({
      name: (titles.get(handle) ?? "").slice(0, 120),
      code,
      location: sku.slice(0, 80),
      retail: {
        price,
        originalPrice,
        unit: options.join(" / ").slice(0, 40),
        note: "",
        offer: "",
        selected: true,
      },
    });
    cleanRetail(item.retail!);
    if (item.code.length > 160) bad("importError", String(index + 2));
    items.push(item);
  });
  if (!items.length) bad("importError");
  if (items.length > 1000) bad("shopifyTooMany");
  const seen = new Set<string>(),
    twice = new Set<string>();
  for (const item of items)
    (seen.has(item.code) ? twice : seen).add(item.code);
  return { items, skipped, duplicates: [...twice] };
}

export type QuantityResult = {
  items: Item[];
  matched: number;
  labels: number;
  missing: string[];
};

// Accepts Shopify's purchase order columns (SKU, Barcode, Supplier SKU,
// Quantity, Cost, Tax) or any pasted table whose rows hold a code and a count.
export function applyQuantities(
  items: Item[],
  table: string[][],
): QuantityResult {
  if (!table.length) bad("shopifyQuantityError");
  const header = table[0];
  let sku = column(header, "sku", "variantsku", "货号", "貨號"),
    barcode = column(header, "barcode", "variantbarcode", "条码", "條碼"),
    quantity = column(
      header,
      "quantity",
      "qty",
      "received",
      "accepted",
      "数量",
      "數量",
    );
  let rows = table;
  if (quantity >= 0 && (sku >= 0 || barcode >= 0)) rows = table.slice(1);
  else {
    // No header: the first cell is the code, the last whole number the count.
    sku = 0;
    barcode = -1;
    quantity = -1;
  }
  const key = (s: string) => s.trim().toLowerCase();
  const wanted = new Map<string, { label: string; count: number }>();
  rows.forEach((cells, index) => {
    const codes = [sku, barcode]
      .filter((i) => i >= 0)
      .map((i) => (cells[i] ?? "").trim())
      .filter(Boolean);
    const raw =
      quantity >= 0
        ? (cells[quantity] ?? "").trim()
        : (cells
            .slice(1)
            .map((c) => c.trim())
            .filter(Boolean)
            .at(-1) ?? "");
    if (!codes.length && !raw) return;
    if (!codes.length || !/^\d{1,4}$/.test(raw))
      bad("shopifyQuantityError", String(index + (rows === table ? 1 : 2)));
    // One order line may name a variant twice (SKU and barcode); count it once.
    const entry = { label: codes[0], count: Number(raw) };
    for (const code of codes) {
      const known = wanted.get(key(code));
      if (known && known !== entry) {
        known.count += entry.count;
        return;
      }
      wanted.set(key(code), entry);
    }
  });
  if (!wanted.size) bad("shopifyQuantityError");
  const used = new Set<object>();
  let matched = 0,
    labels = 0;
  const next = items.map((item) => {
    const entry =
      wanted.get(key(item.location)) ?? wanted.get(key(item.code)) ?? null;
    const hit = entry && !used.has(entry) && (item.location || item.code);
    if (hit) {
      used.add(entry);
      if (entry.count > 0) {
        matched++;
        labels += entry.count;
      }
    }
    // Quantities now mirror the order: a product that is not on it prints none.
    // This also keeps a large catalogue inside the 1,000-label project limit.
    return {
      ...item,
      copies: hit ? entry.count : 0,
      retail: { ...item.retail!, selected: !!hit && entry.count > 0 },
    };
  });
  if (labels > 1000) bad("limit");
  const missing = [...new Set(wanted.values())]
    .filter((entry) => !used.has(entry))
    .map((entry) => entry.label);
  return { items: next, matched, labels, missing };
}
