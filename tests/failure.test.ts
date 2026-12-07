import test from "node:test";
import assert from "node:assert/strict";
import {
  REASONS,
  STEPS,
  failureReason,
  tagFailure,
  errorReport,
  NATIVE_ERROR,
} from "../src/core/failure";
import { mapRows, parseTable, headerLooksMissing } from "../src/core/batch";

const ipc = (channel: string, inner: string) =>
  Error(`Error invoking remote method '${channel}': ${inner}`);
const mapping = { data: 0, name: 1, quantity: 2, type: -1, captionAbove: -1, captionBelow: -1 };

test("the reason list is exactly the one the server accepts", () => {
  // UsageStore.validMetric refuses anything else, so a drift here is a lost count.
  assert.deepEqual([...REASONS], [
    "err_invalid_url", "err_failed", "err_aborted", "err_file_not_found", "err_access_denied",
    "err_out_of_memory", "err_insufficient_resources", "err_timed_out",
    "enospc", "eacces", "eperm", "ebusy", "enoent", "erofs", "emfile",
    "native", "app", "quantity", "row_limit", "table", "data",
  ]);
  assert.deepEqual([...STEPS], ["generate", "import", "print", "export"]);
});

test("errors tagged where they are thrown keep their reason", () => {
  assert.equal(failureReason(tagFailure(Error("Maximum 10,000 rows per project."), "row_limit")), "row_limit");
  assert.equal(failureReason(tagFailure(Error("anything"), "table")), "table");
  // A tag outside the list is ignored rather than sent.
  assert.equal(failureReason(Object.assign(Error("x"), { reason: "my file.csv" })), "app");
});

test("import errors from batch.ts are classified at the throw site", () => {
  const rows = [["data", "name", "Qty"], ["0001", "A", "2"]];
  assert.throws(() => mapRows(rows, mapping, false), (e) => failureReason(e) === "quantity");
  assert.throws(() => parseTable("a,\"b\nc"), (e) => failureReason(e) === "table");
  assert.throws(() => parseTable("x\n".repeat(10_002)), (e) => failureReason(e) === "table");
});

test("Chromium network errors map to their lowercase name, with or without net::", () => {
  assert.equal(failureReason(Error("net::ERR_FAILED")), "err_failed");
  assert.equal(failureReason(ipc("print", "Error: ERR_FAILED (-2) loading 'barcodemate://print/1'")), "err_failed");
  assert.equal(failureReason(ipc("print", "Error: ERR_ABORTED (-3) loading 'x'")), "err_aborted");
  assert.equal(failureReason(Object.assign(Error("load failed"), { code: "ERR_TIMED_OUT" })), "err_timed_out");
  // One the server does not know is not invented: it falls back to app.
  assert.equal(failureReason(Error("net::ERR_NAME_NOT_RESOLVED")), "app");
});

test("Node file-system errors map to their lowercase code, also after crossing IPC", () => {
  assert.equal(failureReason(Object.assign(Error("no space"), { code: "ENOSPC" })), "enospc");
  for (const code of ["ENOSPC", "EACCES", "EPERM", "EBUSY", "ENOENT", "EROFS", "EMFILE"])
    assert.equal(
      failureReason(ipc("file:save", `Error: ${code}: something, open '/Users/someone/labels.zip.123.tmp'`)),
      code.toLowerCase(),
    );
});

test("print-layer failures are native; everything else of ours is app", () => {
  assert.equal(failureReason(ipc("print", `${NATIVE_ERROR}: failed`)), "native");
  assert.equal(failureReason(Object.assign(Error("failed"), { name: NATIVE_ERROR })), "native");
  assert.equal(failureReason(ipc("print", "Error: Invalid print document.")), "app");
  assert.equal(failureReason(new TypeError("Cannot read properties of undefined")), "app");
  assert.equal(failureReason("a thrown string"), "app");
  assert.equal(failureReason(undefined), "app");
  assert.equal(failureReason(null), "app");
});

test("whatever is thrown, the reason is always one of the fixed codes", () => {
  const known = new Set<string>(REASONS);
  for (const e of [Error("/Users/a/b.csv"), "x", 42, {}, { code: 7 }, { reason: 1 }, Error("ERR_SOMETHING_NEW")])
    assert(known.has(failureReason(e)));
});

test("an error report carries only the error, step, reason, version, platform and the person's own words", () => {
  const body = errorReport({
    step: "import",
    reason: "quantity",
    message: "Row 1: quantity must be an integer from 1 to 10,000.\u0007",
    version: "0.5.7",
    platform: "darwin",
    language: "zh-Hans",
    comment: "  It was my stock list  ",
    email: "",
  });
  assert.deepEqual(Object.keys(body).sort(), [
    "consent", "email", "language", "nickname", "source", "text", "title", "version", "visibility", "website",
  ]);
  assert.equal(body.title, "[Error report] import · quantity");
  assert.equal(body.visibility, "private");
  assert.equal(body.consent, "feedback-v1");
  assert.equal(body.source, "desktop");
  assert.match(body.text, /^Step: import$/m);
  assert.match(body.text, /^Reason code: quantity$/m);
  assert.match(body.text, /^App version: 0\.5\.7$/m);
  assert.match(body.text, /^System: darwin$/m);
  assert.match(body.text, /^Error: Row 1: quantity must be an integer from 1 to 10,000\.$/m);
  assert.match(body.text, /\nComment:\nIt was my stock list$/);
  // The server refuses control characters, and the limits it enforces hold.
  assert(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(body.text));
  assert(body.title.length <= 100);
  const long = errorReport({
    step: "export", reason: "err_insufficient_resources", message: "x".repeat(20_000), version: "0.5.7",
    platform: "win32", language: "en", comment: "y".repeat(20_000), email: "",
  });
  assert(long.text.length <= 5000);
  assert(long.title.length <= 100);
  // No comment, no comment section.
  assert(!errorReport({ step: "print", reason: "native", message: "", version: "0.5.7", platform: "darwin", language: "en", comment: " ", email: "" }).text.includes("Comment:"));
});

test("the header hint fires when the first row looks like column names and the option is off", () => {
  const withQty = [["SKU", "Name", "Qty"], ["0001", "A", "2"], ["0002", "B", "1"]];
  assert.equal(headerLooksMissing(withQty, mapping, false), true);
  // Already on: nothing to suggest.
  assert.equal(headerLooksMissing(withQty, mapping, true), false);
  // A number in the first row's copies cell is data.
  assert.equal(headerLooksMissing([["0001", "A", "2"], ["0002", "B", "1"]], mapping, false), false);
  // No later row has a number there either: the wrong column, not a header.
  assert.equal(headerLooksMissing([["SKU", "Name", "Qty"], ["0001", "A", "two"]], mapping, false), false);
  // An empty first cell is not taken for a header.
  assert.equal(headerLooksMissing([["SKU", "Name", ""], ["0001", "A", "2"]], mapping, false), false);

  const noQty = { data: 0, quantity: -1 };
  assert.equal(headerLooksMissing([["Barcode", "Name"], ["0001", "A"], ["0002", "B"], ["X", "C"]], noQty, false), true);
  assert.equal(headerLooksMissing([["Barcode 2024", "Name"], ["0001", "A"], ["0002", "B"]], noQty, false), false);
  assert.equal(headerLooksMissing([["apple"], ["pear"], ["plum"]], noQty, false), false);
  assert.equal(headerLooksMissing([["Barcode"], ["A1"], ["B"], ["C"]], noQty, false), false);
  // One row alone cannot be compared with anything.
  assert.equal(headerLooksMissing([["Barcode"]], noQty, false), false);
});
