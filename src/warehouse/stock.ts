import type { Paper, WarehouseProject } from "./core";

// The catalogue of printers and label stock offered in the label tools.
// Dimensions come from manufacturer templates and product pages; each stock
// is named the way it is printed on the box, so nobody converts inches.
export type StockGroup =
  "a4" | "letter" | "dymo" | "brother" | "inch" | "multi";
export type Stock = {
  key: string;
  name: string;
  group: StockGroup;
  paper: Paper;
  // US retail price of one genuine label in cents, cheapest to dearest shop,
  // read on 2026-11-27. Only set where the stock is dear enough to mention.
  cents?: [number, number];
};
const base: Record<string, Paper> = {
  "roll-102x152": {
    medium: "roll",
    pageWidth: 102,
    pageHeight: 152,
    width: 100,
    height: 75,
    columns: 1,
    rows: 2,
    left: 1,
    top: 1,
    gapX: 0,
    gapY: 0,
  },
  "roll-1": {
    medium: "roll",
    pageWidth: 104,
    pageHeight: 50,
    width: 100,
    height: 50,
    columns: 1,
    rows: 1,
    left: 2,
    top: 0,
    gapX: 0,
    gapY: 3,
  },
  "roll-2": {
    medium: "roll",
    pageWidth: 106,
    pageHeight: 30,
    width: 50,
    height: 30,
    columns: 2,
    rows: 1,
    left: 2,
    top: 0,
    gapX: 2,
    gapY: 3,
  },
  "roll-3": {
    medium: "roll",
    pageWidth: 98,
    pageHeight: 20,
    width: 30,
    height: 20,
    columns: 3,
    rows: 1,
    left: 2,
    top: 0,
    gapX: 2,
    gapY: 3,
  },
  a4: {
    medium: "sheet",
    pageWidth: 210,
    pageHeight: 297,
    width: 63.5,
    height: 38.1,
    columns: 3,
    rows: 7,
    left: 7.25,
    top: 15.15,
    gapX: 2.5,
    gapY: 0,
  },
  letter: {
    medium: "sheet",
    pageWidth: 215.9,
    pageHeight: 279.4,
    width: 66.675,
    height: 25.4,
    columns: 3,
    rows: 10,
    left: 4.7625,
    top: 12.7,
    gapX: 3.175,
    gapY: 0,
  },
};
const mm = (inches: number) => Math.round(inches * 25.4 * 10000) / 10000;
// One label per "page" on a roll, in reading orientation.
const single = (width: number, height: number): Paper => ({
  medium: "roll",
  pageWidth: width,
  pageHeight: height,
  width,
  height,
  columns: 1,
  rows: 1,
  left: 0,
  top: 0,
  gapX: 0,
  gapY: 3,
});
// A sheet described the way label templates are: margins, label and pitch.
const sheet = (
  page: [number, number],
  label: [number, number],
  grid: [number, number],
  margin: [number, number],
  pitch: [number, number],
): Paper => ({
  medium: "sheet",
  pageWidth: page[0],
  pageHeight: page[1],
  width: label[0],
  height: label[1],
  columns: grid[0],
  rows: grid[1],
  left: margin[0],
  top: margin[1],
  gapX: Math.round((pitch[0] - label[0]) * 10000) / 10000,
  gapY: Math.round((pitch[1] - label[1]) * 10000) / 10000,
});
const LETTER: [number, number] = [215.9, 279.4];
const A4: [number, number] = [210, 297];
const letter = (
  w: number,
  h: number,
  columns: number,
  rows: number,
  left: number,
  top: number,
  pitchX: number,
  pitchY: number,
) =>
  sheet(
    LETTER,
    [mm(w), mm(h)],
    [columns, rows],
    [mm(left), mm(top)],
    [mm(pitchX), mm(pitchY)],
  );
const a4 = (
  w: number,
  h: number,
  columns: number,
  rows: number,
  left: number,
  top: number,
  pitchX = w,
  pitchY = h,
) => sheet(A4, [w, h], [columns, rows], [left, top], [pitchX, pitchY]);

export const stocks: Stock[] = [
  // SHEETS-LETTER
  {
    key: "letter",
    name: "Avery 5160 · 8160",
    group: "letter",
    paper: base.letter,
  },
  {
    key: "avery-5161",
    name: "Avery 5161",
    group: "letter",
    paper: letter(4, 1, 2, 10, 0.15625, 0.5, 4.1875, 1),
  },
  {
    key: "avery-5162",
    name: "Avery 5162",
    group: "letter",
    paper: letter(4, 4 / 3, 2, 7, 0.15625, 5 / 6, 4.1875, 4 / 3),
  },
  {
    key: "avery-5159",
    name: "Avery 5159",
    group: "letter",
    paper: letter(4, 1.5, 2, 7, 0.15625, 0.25, 4.1875, 1.5),
  },
  {
    key: "avery-5163",
    name: "Avery 5163",
    group: "letter",
    paper: letter(4, 2, 2, 5, 0.15625, 0.5, 4.1875, 2),
  },
  {
    key: "avery-5164",
    name: "Avery 5164",
    group: "letter",
    paper: letter(4, 10 / 3, 2, 3, 0.15625, 0.5, 4.1875, 10 / 3),
  },
  {
    key: "avery-5168",
    name: "Avery 5168",
    group: "letter",
    paper: letter(3.5, 5, 2, 2, 0.5, 0.5, 4, 5),
  },
  {
    key: "avery-5167",
    name: "Avery 5167",
    group: "letter",
    paper: letter(1.75, 0.5, 4, 20, 0.28125, 0.5, 2.0625, 0.5),
  },
  // SHEETS-A4
  { key: "a4", name: "Avery L7160", group: "a4", paper: base.a4 },
  {
    key: "avery-l7159",
    name: "Avery L7159",
    group: "a4",
    paper: a4(63.5, 33.9, 3, 8, 7.25, 12.9, 66),
  },
  {
    key: "avery-l7161",
    name: "Avery L7161",
    group: "a4",
    paper: a4(63.5, 46.6, 3, 6, 7.25, 8.7, 66),
  },
  {
    key: "avery-l7162",
    name: "Avery L7162",
    group: "a4",
    paper: a4(99.1, 33.9, 2, 8, 4.65, 12.9, 101.6),
  },
  {
    key: "avery-l7163",
    name: "Avery L7163",
    group: "a4",
    paper: a4(99.1, 38.1, 2, 7, 4.65, 15.15, 101.6),
  },
  {
    key: "avery-l7173",
    name: "Avery L7173",
    group: "a4",
    paper: a4(99.1, 57, 2, 5, 4.65, 6, 101.6),
  },
  {
    key: "avery-l7165",
    name: "Avery L7165",
    group: "a4",
    paper: a4(99.1, 67.7, 2, 4, 4.65, 13.1, 101.6),
  },
  {
    key: "avery-l7157",
    name: "Avery L7157",
    group: "a4",
    paper: a4(64, 24.3, 3, 11, 6.46, 14, 66.54),
  },
  {
    key: "avery-l7651",
    name: "Avery L7651",
    group: "a4",
    paper: a4(38.1, 21.2, 5, 13, 4.75, 10.7, 40.6),
  },
  {
    key: "avery-3474",
    name: "Avery Zweckform 3474",
    group: "a4",
    paper: a4(70, 37, 3, 8, 0, 0),
  },
  {
    key: "avery-3475",
    name: "Avery Zweckform 3475",
    group: "a4",
    paper: a4(70, 36, 3, 8, 0, 4.5),
  },
  {
    key: "avery-3652",
    name: "Avery Zweckform 3652",
    group: "a4",
    paper: a4(70, 42.3, 3, 7, 0, 0),
  },
  {
    key: "avery-3651",
    name: "Avery Zweckform 3651",
    group: "a4",
    paper: a4(52.5, 29.7, 4, 10, 0, 0),
  },
  {
    key: "avery-3657",
    name: "Avery Zweckform 3657",
    group: "a4",
    paper: a4(48.5, 25.4, 4, 10, 8, 21.5),
  },
  {
    key: "avery-3483",
    name: "Avery Zweckform 3483",
    group: "a4",
    paper: a4(105, 148, 2, 2, 0, 0),
  },
  // ROLLS
  {
    key: "label-54x25",
    name: "Dymo 30336",
    group: "dymo",
    paper: single(54, 25.4),
    cents: [4.8, 8.5],
  },
  {
    key: "label-89x28",
    name: "Dymo 30252 · 30320",
    group: "dymo",
    paper: single(88.9, 28.6),
    cents: [3.6, 4.1],
  },
  {
    key: "label-57x32",
    name: "Dymo 30334",
    group: "dymo",
    paper: single(57.15, 31.75),
  },
  {
    key: "dymo-30332",
    name: "Dymo 30332",
    group: "dymo",
    paper: single(25.4, 25.4),
    cents: [2.7, 3.8],
  },
  {
    key: "dymo-30347",
    name: "Dymo 30347",
    group: "dymo",
    paper: single(38.1, 25.4),
  },
  {
    key: "dymo-30330",
    name: "Dymo 30330",
    group: "dymo",
    paper: single(50.8, 19.05),
  },
  {
    key: "dymo-30346",
    name: "Dymo 30346",
    group: "dymo",
    paper: single(47.625, 12.7),
  },
  {
    key: "dymo-30327",
    name: "Dymo 30327",
    group: "dymo",
    paper: single(87.3125, 14.2875),
  },
  {
    key: "dymo-30321",
    name: "Dymo 30321",
    group: "dymo",
    paper: single(88.9, 35.56),
  },
  {
    key: "dymo-30324",
    name: "Dymo 30324",
    group: "dymo",
    paper: single(69.85, 53.975),
  },
  {
    key: "dymo-30323",
    name: "Dymo 30323",
    group: "dymo",
    paper: single(101.6, 53.975),
  },
  {
    key: "dymo-30256",
    name: "Dymo 30256",
    group: "dymo",
    paper: single(101.6, 58.7375),
  },
  {
    key: "dymo-1744907",
    name: "Dymo 1744907 · 4XL / 5XL",
    group: "dymo",
    paper: single(104, 159),
  },
  // Sizes as Brother lists them for the US.
  {
    key: "dk-1201",
    name: "Brother DK-1201",
    group: "brother",
    paper: single(90.3, 29),
  },
  {
    key: "dk-1209",
    name: "Brother DK-1209",
    group: "brother",
    paper: single(62, 28.9),
  },
  {
    key: "dk-1204",
    name: "Brother DK-1204",
    group: "brother",
    paper: single(54.3, 17),
  },
  {
    key: "dk-1203",
    name: "Brother DK-1203",
    group: "brother",
    paper: single(87.1, 17),
  },
  {
    key: "dk-1208",
    name: "Brother DK-1208",
    group: "brother",
    paper: single(90.3, 38),
  },
  {
    key: "dk-1221",
    name: "Brother DK-1221",
    group: "brother",
    paper: single(23, 23),
  },
  {
    key: "dk-1202",
    name: "Brother DK-1202",
    group: "brother",
    paper: single(100, 62),
  },
  {
    key: "dk-1240",
    name: "Brother DK-1240 · QL-1100 / 1110",
    group: "brother",
    paper: single(101, 50.5),
  },
  {
    key: "dk-1241",
    name: "Brother DK-1241 · QL-1100 / 1110",
    group: "brother",
    paper: single(101, 152),
  },
  {
    key: "dk-1247",
    name: "Brother DK-1247 · QL-1100 / 1110",
    group: "brother",
    paper: single(103, 164),
  },
  {
    key: "label-51x25",
    name: "2 × 1 in",
    group: "inch",
    paper: single(50.8, 25.4),
  },
  {
    key: "inch-57x32",
    name: "2.25 × 1.25 in",
    group: "inch",
    paper: single(57.15, 31.75),
  },
  {
    key: "label-76x25",
    name: "3 × 1 in",
    group: "inch",
    paper: single(76.2, 25.4),
  },
  {
    key: "label-76x51",
    name: "3 × 2 in",
    group: "inch",
    paper: single(76.2, 50.8),
  },
  {
    key: "inch-32x25",
    name: "1.25 × 1 in",
    group: "inch",
    paper: single(31.75, 25.4),
  },
  {
    key: "inch-38x25",
    name: "1.5 × 1 in",
    group: "inch",
    paper: single(38.1, 25.4),
  },
  {
    key: "inch-57x19",
    name: "2.25 × 0.75 in",
    group: "inch",
    paper: single(57.15, 19.05),
  },
  {
    key: "inch-102x25",
    name: "4 × 1 in",
    group: "inch",
    paper: single(101.6, 25.4),
  },
  {
    key: "inch-102x51",
    name: "4 × 2 in",
    group: "inch",
    paper: single(101.6, 50.8),
  },
  {
    key: "inch-102x76",
    name: "4 × 3 in",
    group: "inch",
    paper: single(101.6, 76.2),
  },
  {
    key: "inch-102x152",
    name: "4 × 6 in",
    group: "inch",
    paper: single(101.6, 152.4),
  },
  { key: "mm-40x30", name: "40 × 30 mm", group: "inch", paper: single(40, 30) },
  { key: "mm-50x30", name: "50 × 30 mm", group: "inch", paper: single(50, 30) },
  { key: "mm-60x40", name: "60 × 40 mm", group: "inch", paper: single(60, 40) },
  {
    key: "mm-100x50",
    name: "100 × 50 mm",
    group: "inch",
    paper: single(100, 50),
  },
  {
    key: "mm-100x100",
    name: "100 × 100 mm",
    group: "inch",
    paper: single(100, 100),
  },
  {
    key: "mm-100x150",
    name: "100 × 150 mm",
    group: "inch",
    paper: single(100, 150),
  },
  { key: "roll-1", name: "", group: "multi", paper: base["roll-1"] },
  { key: "roll-2", name: "", group: "multi", paper: base["roll-2"] },
  { key: "roll-3", name: "", group: "multi", paper: base["roll-3"] },
  {
    key: "roll-102x152",
    name: "",
    group: "multi",
    paper: base["roll-102x152"],
  },
];

export const printerModels: {
  id: string;
  name: string;
  groups: StockGroup[];
  // The stock loaded when this model is picked.
  paper: string;
  // Refuses rolls without the maker's chip.
  locked?: boolean;
  // Known to take third-party rolls.
  open?: boolean;
}[] = [
  {
    id: "dymo-450",
    name: "Dymo LabelWriter 450 · 4XL",
    groups: ["dymo"],
    paper: "label-54x25",
    open: true,
  },
  {
    id: "dymo-550",
    name: "Dymo LabelWriter 550 · 550 Turbo · 5XL",
    groups: ["dymo"],
    paper: "label-54x25",
    locked: true,
  },
  {
    id: "dymo-wireless",
    name: "Dymo LabelWriter Wireless",
    groups: ["dymo"],
    paper: "label-54x25",
  },
  {
    id: "brother-ql",
    name: "Brother QL",
    groups: ["brother"],
    paper: "dk-1201",
  },
  {
    id: "zebra",
    name: "Zebra ZD · GK · GX",
    groups: ["inch", "multi"],
    paper: "label-51x25",
  },
  { id: "rollo", name: "Rollo", groups: ["inch"], paper: "inch-102x152" },
  {
    id: "shipping",
    name: "Munbyn · Jadens · Phomemo · iDPRT",
    groups: ["inch"],
    paper: "inch-102x152",
  },
];

const fields = [
  "pageWidth",
  "pageHeight",
  "width",
  "height",
  "columns",
  "rows",
  "left",
  "top",
  "gapX",
  "gapY",
] as const;
const same = (a: Paper, b: Paper) =>
  a.medium === b.medium &&
  fields.every((k) => Math.abs((a[k] ?? 0) - (b[k] ?? 0)) < 0.005);
// The named stock a project is on: the one it remembers if the paper still
// matches it, otherwise the first whose dimensions match.
export function stockOf(
  p: Pick<WarehouseProject, "paper" | "stock">,
): Stock | undefined {
  const kept = stocks.find((s) => s.key === p.stock);
  return kept && same(kept.paper, p.paper)
    ? kept
    : stocks.find((s) => same(s.paper, p.paper));
}
// Letter where shops buy Letter; A4 everywhere else.
export function homeSheet(): "a4" | "letter" {
  const tag = typeof navigator === "undefined" ? "" : navigator.language;
  return /-(US|CA|MX|PH|CO|CL|VE|GT|CR|PA|DO|PR)\b/i.test(tag)
    ? "letter"
    : "a4";
}
