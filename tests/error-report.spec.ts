import { test, expect, _electron as electron } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { settled } from "./profile";

// The import that fails most (2026-12-06: 16 app_fail:import) is a header row
// read as data. The app hints at the header option, and when a step fails the
// person can send the error text themselves — but only after seeing it all.
test("an import hints at the header option, and a failed step sends an error report only on request", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "barcodemate-error-report-"));
  await settled(temp);
  const posted: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST" && req.url === "/api/feedback") {
      posted.push({ headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
      res.statusCode = 201;
      res.end(JSON.stringify({ id: randomBytes(16).toString("hex"), token: randomBytes(32).toString("hex"), visibility: "private" }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const app = await electron.launch({
    ...(process.env.BARCODEMATE_EXECUTABLE ? { executablePath: process.env.BARCODEMATE_EXECUTABLE, args: [] } : { args: ["."] }),
    env: { ...process.env, BARCODEMATE_TEST_DIR: temp, BARCODEMATE_FEEDBACK_API: endpoint, BARCODEMATE_HOME_API: "" },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector("h1");
    await page.locator("#language-select").selectOption("en");
    await page.getByRole("button", { name: "Batch data", exact: true }).click();
    await page.getByRole("button", { name: "Paste / import", exact: true }).click();
    await page.getByLabel("Paste your data", { exact: true }).fill("code,title,count\n00001234,Tea,2\n00004567,Coffee,3");
    await page.getByRole("combobox", { name: "Copies", exact: true }).selectOption("2");
    const hint = page.locator(".header-hint");
    // The header option is on by default: nothing to say.
    await expect(hint).toHaveCount(0);
    await page.getByLabel("First row contains column names", { exact: true }).uncheck();
    await expect(hint).toContainText("looks like column names");
    // The hint never changes the option by itself.
    await expect(page.getByLabel("First row contains column names", { exact: true })).not.toBeChecked();

    // Imported anyway, the column names are a row with a problem, listed with the others; nothing is imported.
    await page.getByRole("button", { name: "Import rows", exact: true }).click();
    await expect(page.locator(".import-problems li")).toHaveText(["Row 1CopiesCopies must be a whole number from 1 to 10,000."]);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    // Taking the hint is the person's own click, and the import then works.
    await page.getByRole("button", { name: "Turn it on", exact: true }).click();
    await expect(hint).toHaveCount(0);
    await page.getByRole("button", { name: "Import rows", exact: true }).click();
    await expect(page.getByLabel("Data row 1", { exact: true })).toHaveValue("00001234");

    // A step that fails outright (here, one row over the 10,000 a project holds) offers the report.
    await page.getByRole("button", { name: "Generate sequence", exact: true }).first().click();
    await page.getByRole("spinbutton", { name: "How many?", exact: true }).fill("9998");
    await page.getByRole("button", { name: "Create sequence", exact: true }).click();
    await page.getByRole("button", { name: "Paste / import", exact: true }).click();
    await page.getByLabel("Paste your data", { exact: true }).fill("code\n00009999");
    await page.getByRole("button", { name: "Import rows", exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Maximum 10,000 rows per project.");
    expect(posted).toHaveLength(0);
    await page.getByRole("button", { name: "Send this error to the developer", exact: true }).click();
    // Still nothing sent: first the person sees exactly what would go.
    expect(posted).toHaveLength(0);
    const preview = page.locator(".error-report-preview");
    await expect(preview).toContainText("[Error report] import · row_limit");
    await expect(preview).toContainText("Step: import");
    await expect(preview).toContainText("System: " + process.platform);
    await expect(preview).toContainText("Error: Maximum 10,000 rows per project.");
    await expect(preview).toContainText(/App version: \d+\.\d+\.\d+/);
    // Nothing from the table beyond what the error itself says.
    await expect(preview).not.toContainText("00009999");
    await page.getByLabel("Comment (optional)", { exact: true }).fill("Too many rows");
    await expect(preview).toContainText("Too many rows");
    // A comment with no email: say it cannot be answered, without blocking.
    const note = page.getByText("Without an email we can read your comment but can't reply to it.");
    await expect(note).toBeVisible();
    await page.getByLabel("Email (optional, if you would like a reply)").fill("a@example.com");
    await expect(note).toBeHidden();
    await page.getByLabel("Email (optional, if you would like a reply)").fill("");
    await expect(note).toBeVisible();
    await mkdir("test-results/screenshots", { recursive: true });
    await page.screenshot({ path: "test-results/screenshots/error-report.png" });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.locator(".error-report")).toContainText("Sent. Thank you");
    expect(posted).toHaveLength(1);
    const { headers, body } = posted[0];
    expect(headers["x-feedback-consent"]).toBe("feedback-v1");
    expect(body.title).toBe("[Error report] import · row_limit");
    expect(body.visibility).toBe("private");
    expect(body.source).toBe("desktop");
    expect(body.consent).toBe("feedback-v1");
    expect(body.text).toContain("Comment:\nToo many rows");
    expect(JSON.stringify(body)).not.toContain("00009999");
    expect(Object.keys(body).sort()).toEqual(
      ["consent", "email", "language", "nickname", "source", "text", "title", "version", "visibility", "website"],
    );
  } finally {
    await app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(temp, { recursive: true, force: true });
  }
});
