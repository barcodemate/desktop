import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  bookWithProblems,
  checkRows,
  columnLetters,
  columnNumber,
  copies,
  decodeText,
  filled,
  parseRecords,
  readBook,
  recordsWithProblems,
  type Mapping,
} from "../src/core/sheet";
import { defaultDesign } from "../src/core/model";

const mapping = (m: Partial<Mapping>): Mapping => ({ data: 0, name: -1, quantity: -1, type: -1, captionAbove: -1, captionBelow: -1, ...m });
const ean = { ...defaultDesign(), type: "ean13" };
const say = (p: { message: string }) => p.message;

test("text in GBK, as Excel saves CSV on Chinese Windows, is read instead of refused", () => {
  // "条码,数量" in GBK.
  const gbk = new Uint8Array([0xcc, 0xf5, 0xc2, 0xeb, 0x2c, 0xca, 0xfd, 0xc1, 0xbf]);
  assert.deepEqual(decodeText(gbk, "zh-CN"), { text: "条码,数量", encoding: "gb18030" });
  // Whatever the system, GBK is tried before falling back to Western.
  assert.equal(decodeText(gbk, "en-US").encoding, "gb18030");
  assert.deepEqual(decodeText(strToU8("﻿a,b"), "zh-CN"), { text: "a,b", encoding: "utf-8" });
  assert.equal(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), "fr-FR").text, "café");
  // "Crème brûlée" in Windows-1252 is also valid GBK; one accented letter at a time says it is not.
  assert.deepEqual(decodeText(new Uint8Array([...strToU8("Cr"), 0xe8, ...strToU8("me br"), 0xfb, ...strToU8("l"), 0xe9, 0x65]), "en-US"), { text: "Crème brûlée", encoding: "windows-1252" });
  // The person can always say which it is.
  assert.equal(decodeText(gbk, "en-US", "big5").encoding, "big5");
});

test("records keep empty rows, so row numbers are the spreadsheet's", () => {
  const { records, delimiter } = parseRecords("code,qty\n111,1\n\n222,2\n");
  assert.equal(delimiter, ",");
  assert.equal(records.length, 4);
  const { rows, lines } = filled(records);
  assert.deepEqual(lines, [1, 2, 4]);
  assert.deepEqual(rows[2], ["222", "2"]);
  assert.equal(parseRecords("a\tb\n1\t2").delimiter, "\t");
  // A quoted line break is one record, as Excel shows it.
  assert.deepEqual(filled(parseRecords('a,b\n"x\ny",1\nz,2').records).lines, [1, 2, 3]);
});

test("copies accept the ways a spreadsheet writes a number, and an empty cell is a problem", () => {
  assert.equal(copies("2"), 2);
  assert.equal(copies(" 1,000 "), 1000);
  assert.equal(copies("1 000"), 1000);
  assert.equal(copies("2.0"), 2);
  assert.equal(copies(""), "Copies is empty.");
  assert.equal(copies(undefined), "Copies is empty.");
  for (const bad of ["0", "2.5", "10001", "abc", "1,00"]) assert.equal(copies(bad), "Copies must be a whole number from 1 to 10,000.", bad);
});

test("every row is checked in one pass, each with all its problems and its spreadsheet row", async () => {
  const text = [
    "code,name,qty",
    "4006381333931,Tea,2", // fine
    "4006381333932,Bad check,1", // wrong check digit
    "",
    "4006381333931,Zero,0", // copies
    "1.23457E+19,Lost digits,", // scientific notation, and empty copies
    "4006381333931,Thousands,\"1,000\"", // fine
    "abc,Letters,3", // not digits
  ].join("\r\n");
  const table = filled(parseRecords(text).records);
  const check = await checkRows(table, mapping({ name: 1, quantity: 2 }), true, ean);
  assert.equal(check.checked, 6);
  assert.equal(check.bad, 4);
  assert.deepEqual(check.rows.map((r) => [r.name, r.quantity]), [["Tea", 2], ["Thousands", 1000]]);
  assert.deepEqual(
    check.problems.map((p) => [p.line, p.field, p.message]),
    [
      [3, "data", "Check digit should be 1."],
      [5, "quantity", "Copies must be a whole number from 1 to 10,000."],
      [6, "data", "Excel turned this number into scientific notation and dropped digits. In Excel, format the column as Text and enter the numbers again."],
      [6, "quantity", "Copies is empty."],
      [8, "data", "Enter 12 digits, or 13 with a check digit."],
    ],
  );
});

test("a format column naming no known format, or a column the file does not have, is a problem on each row", async () => {
  const table = filled(parseRecords("code,type\nMATE-1,code128\nMATE-2,nonsense").records);
  const check = await checkRows(table, mapping({ type: 1 }), true, defaultDesign());
  assert.equal(check.rows[0].type, "code128");
  assert.deepEqual(check.problems.map((p) => [p.line, p.field]), [[3, "type"]]);
  const stale = await checkRows(filled(parseRecords("MATE-1\nMATE-2").records), mapping({ quantity: 2 }), false, defaultDesign());
  assert.deepEqual(stale.problems.map((p) => [p.line, p.message]), [[1, "Copies is empty."], [2, "Copies is empty."]]);
});

test("the copy of a CSV has every row as it was and the problems in one more column", async () => {
  const source = parseRecords("code,name,qty\n4006381333931,Tea,2\n\n4006381333932,\"Bad, check\",1\n", ",");
  const table = filled(source.records);
  const check = await checkRows(table, mapping({ name: 1, quantity: 2 }), true, ean);
  const out = recordsWithProblems(source, check.problems, (p) => "第 " + p.line + " 行：" + p.message, "错误原因", 1);
  assert.ok(out.startsWith("﻿"), "UTF-8 with a byte-order mark, so Excel reads it right");
  assert.deepEqual(out.slice(1).split("\r\n"), [
    "code,name,qty,错误原因",
    "4006381333931,Tea,2",
    "",
    '4006381333932,"Bad, check",1,第 4 行：Check digit should be 1.',
  ]);
});

test("an Excel workbook is read from its first visible sheet, numbered as Excel numbers it", () => {
  const book = readBook(new Uint8Array(readFileSync(new URL("./fixtures/import-problems.xlsx", import.meta.url))));
  assert.equal(book.sheetName, "商品");
  const { rows, lines } = filled(book.records);
  assert.deepEqual(lines, [1, 2, 4, 5, 6, 7, 8]);
  assert.deepEqual(rows[0], ["条码", "品名", "数量"]);
  assert.deepEqual(rows[1], ["4006381333931", "茶 & 咖啡 <特>", "2"]);
  // A long code Excel stored as a number is shown as Excel stored it, not with made-up digits.
  assert.match(rows[4][0], /e\+19$/i);
  assert.deepEqual(rows[6], ["4006381333931", "Empty qty"]);
});

/** A workbook the way Excel itself writes one: shared strings, rich text runs, phonetic guides. */
function excelStyle() {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    "xl/workbook.xml": strToU8('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Hidden" sheetId="2" state="hidden" r:id="rId2"/><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>'),
    "xl/sharedStrings.xml": strToU8('<sst><si><t>code</t></si><si><r><t>q</t></r><r><rPr><b/></rPr><t xml:space="preserve">ty</t></r></si><si><t>MATE_x000D_1</t><rPh><t>ignored</t></rPh></si><si/></sst>'),
    "xl/worksheets/sheet1.xml": strToU8('<worksheet><dimension ref="A1:B3"/><sheetData><row r="1" spans="1:2"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2" spans="1:2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1</v></c></row><row r="3" spans="1:2"><c r="A3" t="str"><v>MATE-2</v></c><c r="B3" t="b"><v>1</v></c></row></sheetData><tableParts count="0"/></worksheet>'),
    "xl/worksheets/sheet2.xml": strToU8("<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>secret</t></is></c></row></sheetData></worksheet>"),
  };
  return zipSync(files);
}

test("shared strings, rich text and hidden sheets are read as Excel shows them", () => {
  const book = readBook(excelStyle());
  assert.equal(book.sheetName, "Data");
  assert.deepEqual(book.records, [["code", "qty"], ["MATE\r1", "1"], ["MATE-2", "TRUE"]]);
  assert.throws(() => readBook(strToU8("code,qty")), /not an Excel workbook/);
});

test("the copy of a workbook gains one column on its first sheet and keeps everything else", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("./fixtures/import-problems.xlsx", import.meta.url)));
  const book = readBook(bytes);
  const check = await checkRows(filled(book.records), mapping({ name: 1, quantity: 2 }), true, ean);
  assert.deepEqual([...new Set(check.problems.map((p) => p.line))], [4, 5, 6, 8]);
  const out = bookWithProblems(bytes, check.problems, say, "Problem", 1);
  const before = unzipSync(bytes), after = unzipSync(out);
  assert.deepEqual(Object.keys(after), Object.keys(before));
  for (const name of Object.keys(before)) if (name !== book.sheetPath) assert.deepEqual(after[name], before[name], name);
  const sheet = strFromU8(after[book.sheetPath]);
  assert.match(sheet, /<dimension ref="A1:D8"\/>/);
  assert.match(sheet, /<row r="1"><c r="A1"[\s\S]*?<c r="D1" t="inlineStr"><is><t xml:space="preserve">Problem<\/t><\/is><\/c><\/row>/);
  assert.match(sheet, /<c r="D4" t="inlineStr"><is><t xml:space="preserve">Check digit should be 1\.<\/t>/);
  assert.match(sheet, /<c r="D8" t="inlineStr"><is><t xml:space="preserve">Copies is empty\.<\/t>/);
  assert.doesNotMatch(sheet, /r="D2"|r="D7"/, "rows that are fine are left alone");
  assert.match(sheet, /<col min="4" max="4" width="60" customWidth="1"\/>/);
  // Read back, it is the same table with the new column.
  const again = readBook(out);
  assert.deepEqual(again.records[1], book.records[1]);
  assert.equal(again.records[3][3], "Check digit should be 1.");

  // Excel's own layout: spans dropped, no <cols> yet, text needing escapes.
  const excel = bookWithProblems(excelStyle(), [{ line: 2, field: "data", message: "a < b & \"c\"\u0001" }], say, "Problem", 1);
  const data = strFromU8(unzipSync(excel)["xl/worksheets/sheet1.xml"]);
  assert.doesNotMatch(data, /<row r="[12]" spans/);
  assert.match(data, /<row r="3" spans="1:2">/, "a row without a problem is untouched");
  assert.match(data, /<cols><col min="3" max="3" width="60" customWidth="1"\/><\/cols><sheetData>/);
  assert.match(data, /<c r="C2" t="inlineStr"><is><t xml:space="preserve">a &lt; b &amp; &quot;c&quot;<\/t>/);
  assert.match(data, /<dimension ref="A1:C3"\/>/);
});

test("column letters", () => {
  assert.deepEqual([1, 26, 27, 52, 703, 16384].map(columnLetters), ["A", "Z", "AA", "AZ", "AAA", "XFD"]);
  assert.deepEqual(["A", "Z", "AA", "XFD"].map(columnNumber), [1, 26, 27, 16384]);
});
