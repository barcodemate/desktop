import { test, expect, _electron as electron } from "@playwright/test";
import { mkdtemp, rm, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { settled } from "./profile";
import { strFromU8, unzipSync } from "fflate";

const fixture = (name: string) => path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", name);

// An import with mistakes used to stop at the first one, so a person fixed a
// row, imported again, and met the next. Now every row is checked at once:
// they are told how many have problems, can open a copy of their own file with
// the problem written on each row, or import only the rows that are fine.
test("every row is checked at once, and the problems go back into a copy of the person's file", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "barcodemate-import-check-"));
  await settled(temp);
  const app = await electron.launch({
    ...(process.env.BARCODEMATE_EXECUTABLE ? { executablePath: process.env.BARCODEMATE_EXECUTABLE, args: [] } : { args: ["."] }),
    env: { ...process.env, BARCODEMATE_TEST_DIR: temp, BARCODEMATE_FEEDBACK_API: "", BARCODEMATE_HOME_API: "" },
  });
  const choose = (file: string) =>
    app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, file);
  const saveTo = (file: string) =>
    app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, file);
  try {
    const page = await app.firstWindow();
    await page.waitForSelector("h1");
    await page.locator("#language-select").selectOption("en");
    await page.getByRole("button", { name: "Batch data", exact: true }).click();
    await page.getByRole("button", { name: "Paste / import", exact: true }).click();

    // A CSV saved by Excel on Chinese Windows is GBK, not UTF-8: read, and the encoding shown.
    await choose(fixture("import-gbk.csv"));
    await page.getByRole("button", { name: "Choose file", exact: true }).click();
    await expect(page.getByLabel("Paste your data", { exact: true })).toHaveValue(/^条码,品名,数量/);
    await expect(page.locator(".encoding-field select")).toHaveValue("gb18030");
    await page.getByRole("combobox", { name: "Name", exact: true }).selectOption("1");
    await page.getByRole("combobox", { name: "Copies", exact: true }).selectOption("2");
    await page.getByRole("button", { name: "Import rows", exact: true }).click();

    // Two of four rows, each with its row number as Excel shows it (the blank line counts).
    const problems = page.locator(".import-problems");
    await expect(problems.getByRole("alert")).toHaveText("2 of 4 rows have problems. Nothing has been imported yet.");
    await expect(problems.locator("li")).toHaveText([
      "Row 3条码Barcode data is empty.",
      "Row 5数量Copies must be a whole number from 1 to 10,000.",
    ]);
    await mkdir("test-results/screenshots", { recursive: true });
    await page.screenshot({ path: "test-results/screenshots/import-problems.png" });

    const copy = path.join(temp, "import-gbk (problems marked).csv");
    await saveTo(copy);
    await page.getByRole("button", { name: "Open a copy of the file with a Problem column", exact: true }).click();
    await expect(page.getByText("Saved import-gbk (problems marked).csv.")).toBeVisible();
    const written = await readFile(copy, "utf8");
    expect(written.split("\r\n")).toEqual([
      "﻿条码,品名,数量,Problem",
      "MATE-1,茶,2",
      ",空的条码,1,条码: Barcode data is empty.",
      "",
      'MATE-3,零份,0,"数量: Copies must be a whole number from 1 to 10,000."',
      'MATE-4,一千份,"1,000"',
    ]);

    // Or only the rows that are fine, on the person's say.
    await page.getByRole("button", { name: "Import only the 2 rows without problems", exact: true }).click();
    await expect(page.getByLabel("Data row 1", { exact: true })).toHaveValue("MATE-1");
    await expect(page.getByLabel("Copies row 2", { exact: true })).toHaveValue("1000");

    // An Excel workbook is read directly; the copy is the same workbook with one more column.
    await page.getByRole("button", { name: "Paste / import", exact: true }).click();
    await choose(fixture("import-problems.xlsx"));
    await page.getByRole("button", { name: "Choose file", exact: true }).click();
    await expect(page.locator(".import-book")).toHaveText(/^Worksheet “商品”: 7 rows\./);
    await page.getByRole("combobox", { name: "Name", exact: true }).selectOption("1");
    await page.getByRole("combobox", { name: "Copies", exact: true }).selectOption("2");
    await page.getByRole("button", { name: "Import rows", exact: true }).click();
    await expect(problems.getByRole("alert")).toHaveText("3 of 6 rows have problems. Nothing has been imported yet.");
    const book = path.join(temp, "import-problems (problems marked).xlsx");
    await saveTo(book);
    await page.getByRole("button", { name: "Open a copy of the workbook with a Problem column", exact: true }).click();
    await expect(page.getByText("Saved import-problems (problems marked).xlsx.")).toBeVisible();
    const sheet = strFromU8(unzipSync(new Uint8Array(await readFile(book)))["xl/worksheets/sheet1.xml"]);
    expect(sheet).toContain('<c r="D1" t="inlineStr"><is><t xml:space="preserve">Problem</t></is></c></row>');
    expect(sheet).toContain('<c r="D8" t="inlineStr"><is><t xml:space="preserve">数量: Copies is empty.</t></is></c></row>');
    expect(sheet).not.toContain('r="D7"');
    // Back to the form, nothing imported; the earlier rows are still the batch.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByRole("button", { name: "Import rows", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByLabel("Data row 3", { exact: true })).toHaveCount(0);
  } finally {
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
});
