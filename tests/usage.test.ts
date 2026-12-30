import { test } from "node:test";
import assert from "node:assert/strict";
import { Usage, allowed, EVENTS, NOTICE } from "../electron/usage";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ID = "00000000-0000-4000-8000-000000000001";
const undecided = { decided: false, enabled: false, install: "" };
const formats = new Set(["code128", "qrcode", "ean13"]);
const store = () => {
  let saved: any = null;
  return {
    data: () => saved,
    read: async () => saved,
    write: async (_name: string, data: string) => { saved = JSON.parse(data); },
  };
};
const recorder = () => {
  const sent: string[] = [];
  return { sent, send: async (body: string) => { sent.push(body); } };
};

test("only whitelisted event and type pairs can be sent", () => {
  assert.equal(allowed("app_start", "0.5.0", formats), true);
  assert.equal(allowed("app_start", "0.5", formats), false);
  assert.equal(allowed("app_start", "'; DROP", formats), false);
  assert.equal(allowed("app_open", "warehouse", formats), true);
  assert.equal(allowed("app_open", "retail", formats), true);
  assert.equal(allowed("app_open", "My private project", formats), false);
  assert.equal(allowed("app_generate", "code128", formats), true);
  assert.equal(allowed("app_generate", "not-a-format", formats), false);
  assert.equal(allowed("app_import", "csv", formats), true);
  assert.equal(allowed("app_import", "xlsx", formats), true);
  assert.equal(allowed("app_import", "/Users/someone/stock.csv", formats), false);
  assert.equal(allowed("app_export", "png", formats), true);
  assert.equal(allowed("app_fail", "print", formats), true);
  assert.equal(allowed("app_fail", "TypeError: cannot read x of undefined", formats), false);
  // Backing out of a dialog is a separate event from a step that threw.
  assert.equal(allowed("app_cancel", "export", formats), true);
  assert.equal(allowed("app_cancel", "print", formats), true);
  assert.equal(allowed("app_cancel", "/Users/someone/labels.pdf", formats), false);
  // A failure's reason: "<step>.<reason>", both from closed lists.
  assert.equal(allowed("app_fail_reason", "import.quantity", formats), true);
  assert.equal(allowed("app_fail_reason", "import.row_limit", formats), true);
  assert.equal(allowed("app_fail_reason", "export.enospc", formats), true);
  assert.equal(allowed("app_fail_reason", "print.native", formats), true);
  assert.equal(allowed("app_fail_reason", "print.err_insufficient_resources", formats), true);
  assert.equal(allowed("app_fail_reason", "import", formats), false);
  assert.equal(allowed("app_fail_reason", "quantity", formats), false);
  assert.equal(allowed("app_fail_reason", "scan.app", formats), false);
  assert.equal(allowed("app_fail_reason", "import.ENOSPC", formats), false);
  assert.equal(allowed("app_fail_reason", "import.quantity.extra", formats), false);
  assert.equal(allowed("app_fail_reason", "import.Row 1: quantity must be", formats), false);
  assert.equal(allowed("app_fail_reason", "export./Users/someone/a.png", formats), false);
  assert.equal(allowed("app_fail", "import.quantity", formats), false);
  assert.equal(allowed("app_everything", "code128", formats), false);
  assert.equal(allowed("app_generate", "x".repeat(41), formats), false);
  // The set is closed: nothing outside it is a valid event at all. The count is
  // asserted so that growing it stays a deliberate, reviewed change.
  for (const event of EVENTS) assert.equal(typeof event, "string");
  assert.equal(EVENTS.length, 9);
});

test("nothing is sent before the notice is agreed to, and no file can imply agreement", async () => {
  const s = store(), r = recorder();
  const usage = new Usage(s, formats, r.send);
  assert.deepEqual(await usage.current(), undecided);
  assert.equal(await usage.track("app_start", "0.5.0"), false);
  assert.deepEqual(r.sent, []);

  // A "no" saved by a version that still offered one is not an answer any
  // more: the notice is shown again, and until then nothing is sent.
  const declined = store();
  await declined.write("usage.json", JSON.stringify({ enabled: false, log: [] }));
  const old = new Usage(declined, formats, r.send);
  assert.deepEqual(await old.current(), undecided);
  assert.equal(await old.track("app_start", "0.5.0"), false);
  assert.deepEqual(r.sent, []);

  const broken = { read: async () => { throw new Error("corrupt"); }, write: async () => {} };
  const second = new Usage(broken, formats, r.send);
  assert.deepEqual(await second.current(), undecided);
  assert.equal(await second.track("app_start", "0.5.0"), false);
});

test("after agreement only permitted payloads leave, and each one is logged locally", async () => {
  const s = store(), r = recorder();
  const usage = new Usage(s, formats, r.send, () => new Date("2026-10-10T08:00:00Z"));
  await usage.accept();
  assert.equal(await usage.track("app_start", "0.5.0"), true);
  assert.equal(await usage.track("app_generate", "qrcode"), true);
  // Refused: not on the whitelist, so it never reaches the network.
  assert.equal(await usage.track("app_generate", "SKU-12345"), false);
  assert.equal(await usage.track("app_note", "hello"), false);
  const { install } = await usage.current();
  assert.match(install, UUID);
  assert.deepEqual(r.sent, [`{"event":"app_start","type":"0.5.0","install":"${install}"}`, `{"event":"app_generate","type":"qrcode","install":"${install}"}`]);
  // Every payload carries exactly three fields and no more, within the server's limit.
  for (const body of r.sent) assert.deepEqual(Object.keys(JSON.parse(body)).sort(), ["event", "install", "type"]);
  assert.ok(JSON.stringify({ event: "app_fail_reason", type: "x".repeat(40), install }).length <= 256);
  // The local log mirrors what was sent, which is what the app shows.
  const log = await usage.sent();
  assert.deepEqual(log.map(e => `${e.event}/${e.type}`), ["app_start/0.5.0", "app_generate/qrcode"]);
  assert.equal(log[0].at, "2026-10-10T08:00:00.000Z");
  assert.equal(log[0].install, install);
  assert.equal(s.data().enabled, true);

  // The local record can be cleared; counting itself has no off switch.
  await usage.forget();
  assert.deepEqual(await usage.sent(), []);
  assert.equal((await usage.current()).enabled, true);
});

test("agreeing to the earlier notice does not cover the installation number", async () => {
  // What 0.5.6 to 0.6.1 left behind: agreement to a text that said no such number exists.
  const s = store(), r = recorder();
  await s.write("usage.json", JSON.stringify({ enabled: true, log: [{ at: "2026-12-20T00:00:00.000Z", event: "app_start", type: "0.6.1" }] }));
  const usage = new Usage(s, formats, r.send);
  assert.deepEqual(await usage.current(), undecided);
  assert.equal(await usage.track("app_start", "0.7.0"), false);
  assert.deepEqual(r.sent, []);
  await usage.accept();
  assert.equal(await usage.track("app_start", "0.7.0"), true);
  // Asked once, and the older record still reads exactly as it was sent.
  assert.equal((await new Usage(s, formats, r.send).current()).decided, true);
  assert.deepEqual((await usage.sent())[0], { at: "2026-12-20T00:00:00.000Z", event: "app_start", type: "0.6.1" });
});

test("a failed send is not retried and never throws", async () => {
  const s = store();
  const usage = new Usage(s, formats, async () => { throw new Error("offline"); });
  await usage.accept();
  assert.equal(await usage.track("app_start", "0.5.0"), false);
  // A failure leaves no local record either: nothing was sent.
  assert.deepEqual(await usage.sent(), []);
});

test("a stored preference and log survive a restart, and the log stays bounded", async () => {
  const s = store(), r = recorder();
  const first = new Usage(s, formats, r.send);
  await first.accept();
  for (let i = 0; i < 250; i++) await first.track("app_generate", "code128");
  assert.equal((await first.sent()).length, 200);

  const second = new Usage({ read: async () => s.data(), write: s.write }, formats, r.send);
  assert.deepEqual(await second.current(), await first.current());
  assert.equal((await second.sent()).length, 200);
  // Another installation gets another number.
  const other = new Usage(store(), formats, r.send);
  assert.notEqual((await other.accept()).install, (await first.current()).install);
});

test("a stored answer is never reported as undecided, even to callers that race the first read", async () => {
  // The renderer asks for the state more than once while starting up. A second
  // caller that arrives mid-read must not be told the question is unanswered:
  // that would put the first-run dialog in front of someone who already answered.
  let release: (value: any) => void = () => {};
  const slow = {
    read: async () => new Promise(resolve => { release = resolve; }),
    write: async () => {},
  };
  const usage = new Usage(slow, formats, async () => {});
  const first = usage.current();
  const second = usage.current();
  const third = usage.current();
  release({ enabled: true, notice: NOTICE, install: ID, log: [{ at: "2026-10-11T00:00:00.000Z", event: "app_start", type: "0.5.0" }] });
  for (const state of await Promise.all([first, second, third]))
    assert.deepEqual(state, { decided: true, enabled: true, install: ID });
  assert.equal((await usage.sent()).length, 1);
});
