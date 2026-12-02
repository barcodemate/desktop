/**
 * Anonymous counts from the website's task pages: did a visitor get from opening the page to a
 * label they could print, and did the print come out. Every value comes from the fixed lists
 * below, which the server holds too (UsageStore.java) and checks again; nothing typed, read
 * from a file or seen on a printer ever goes in one.
 *
 * This runs only on the website. The desktop app keeps its own app_* counts and never calls it,
 * and a page served anywhere but barcodemate.com sends nothing either.
 */
export const TASK_PAGES = ["batch", "warehouse", "retail", "shopify", "home"] as const;
export const TASK_STEPS = ["open", "import", "ready", "output"] as const;
/**
 * How a task ended. Opening the batch page's print preview does not finish one; sending the labels to
 * the system print dialog does, though the browser never says whether the print was then made.
 */
export const TASK_OUTPUTS = ["print_preview", "print_dialog", "pdf", "zip_png", "zip_svg", "print_zip", "zpl", "http", "ble"] as const;
export const TASK_FAILS = ["import_type", "import_empty", "import_unreadable", "export_failed", "export_cancelled"] as const;
export const PRINT_CHANNELS = ["http", "ble"] as const;
export const PRINT_RESULTS = ["sent", "failed", "declined", "no_answer", "forced", "lost"] as const;
export const PRINT_SPEEDS = ["lt1", "1to3", "3to10", "gt10"] as const;
export const CHECK_WAYS = ["system", "http", "ble"] as const;
export const CHECK_ANSWERS = ["shown", "yes", "no", "no_offset", "no_size", "no_scan", "no_print", "no_other"] as const;
/** After a "not right" with a reason, the page offers a fix; did it help? */
export const FIX_REASONS = ["offset", "size", "scan", "blank"] as const;
export const FIX_RESULTS = ["fixed", "not_fixed"] as const;

export type TaskPage = (typeof TASK_PAGES)[number];
export type TaskOutput = (typeof TASK_OUTPUTS)[number];
export type TaskFail = (typeof TASK_FAILS)[number];
export type PrintChannel = (typeof PRINT_CHANNELS)[number];
export type PrintResult = (typeof PRINT_RESULTS)[number];
export type CheckWay = (typeof CHECK_WAYS)[number];
export type CheckAnswer = (typeof CHECK_ANSWERS)[number];
export type FixReason = (typeof FIX_REASONS)[number];

const parts = (type: string, ...lists: readonly (readonly string[])[]) => {
  const values = type.split(".");
  return values.length === lists.length && values.every((value, index) => lists[index].includes(value));
};
/** The same rules the server applies; a value outside them is never sent. */
export function validTaskMetric(event: string, type: string) {
  switch (event) {
    case "task_step": return parts(type, TASK_PAGES, TASK_STEPS);
    case "task_output": return parts(type, TASK_PAGES, TASK_OUTPUTS);
    case "task_fail": return parts(type, TASK_PAGES, TASK_FAILS);
    case "print_send": return parts(type, TASK_PAGES, PRINT_CHANNELS, PRINT_RESULTS);
    case "print_speed": return parts(type, PRINT_CHANNELS, PRINT_SPEEDS);
    case "print_check": return parts(type, TASK_PAGES, CHECK_WAYS, CHECK_ANSWERS);
    case "print_fix": return parts(type, TASK_PAGES, FIX_REASONS, FIX_RESULTS);
    default: return false;
  }
}

/** On the website, for a visitor who has not asked not to be tracked. */
export function countingAllowed() {
  return typeof location !== "undefined" && location.hostname === "barcodemate.com" && navigator.doNotTrack !== "1"
    && !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl;
}

function send(event: string, type: string) {
  if (!countingAllowed() || !validTaskMetric(event, type)) return;
  void fetch("/api/usage", {
    method: "POST", credentials: "omit", keepalive: true, referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event, type }),
  }).catch(() => {}); // Counting never stands in the way of the work.
}

// One count per step and visit, except that each file read in starts its task over:
// adjusting and exporting the same labels again does not count as another finished task.
const counted = new Set<string>();
function step(page: TaskPage, name: (typeof TASK_STEPS)[number]) {
  const key = `${page}.${name}`;
  if (name === "import") { counted.delete(`${page}.ready`); counted.delete(`${page}.output`); }
  else if (counted.has(key)) return;
  counted.add(key);
  send("task_step", key);
}

export const taskOpened = (page: TaskPage) => step(page, "open");

// Components shared with the desktop app (warehouse, retail, home labels) ask which website page
// they are on. Only the website's entry files name one, so in the app this stays null and the
// components count nothing here.
let current: TaskPage | null = null;
export function openTaskPage(page: TaskPage) { current = page; taskOpened(page); }
export const taskPage = () => current;
export const taskImported = (page: TaskPage) => step(page, "import");
/** The labels read in are all valid and could be printed now. */
export const taskReady = (page: TaskPage) => step(page, "ready");
export function taskOutput(page: TaskPage, how: TaskOutput) {
  send("task_output", `${page}.${how}`);
  if (how !== "print_preview") step(page, "output");
}
export const taskFailed = (page: TaskPage, reason: TaskFail) => send("task_fail", `${page}.${reason}`);

export function printSent(page: TaskPage, channel: PrintChannel, result: PrintResult) {
  send("print_send", `${page}.${channel}.${result}`);
}
/** How long each label took on the way to the printer, in four bands. */
export function printSpeed(channel: PrintChannel, milliseconds: number, labels: number) {
  if (!(labels > 0) || !(milliseconds >= 0)) return;
  const seconds = milliseconds / 1000 / labels;
  send("print_speed", `${channel}.${seconds < 1 ? "lt1" : seconds < 3 ? "1to3" : seconds < 10 ? "3to10" : "gt10"}`);
}
export const printChecked = (page: TaskPage, way: CheckWay, answer: CheckAnswer) => send("print_check", `${page}.${way}.${answer}`);
export const printFixed = (page: TaskPage, reason: FixReason, fixed: boolean) => send("print_fix", `${page}.${reason}.${fixed ? "fixed" : "not_fixed"}`);
