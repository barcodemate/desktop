/**
 * Why a step failed, as one word from a closed list.
 *
 * app_fail says which step threw and nothing else, because the error text can
 * hold a file name or a cell from someone's table. That left sixteen failed
 * imports on 2026-12-06 with no way to tell a bad CSV from a full disk. A
 * reason code answers that without carrying any of the text: every value is
 * fixed here, and anything this module cannot place becomes "app".
 *
 * The server keeps the same list (UsageStore.validMetric) and refuses the rest,
 * so a code added here must be added there first.
 */

export const STEPS = ["generate", "import", "print", "export"] as const;
export type Step = (typeof STEPS)[number];

export const REASONS = [
  // Chromium network/loading errors, e.g. a print window that would not load.
  "err_invalid_url",
  "err_failed",
  "err_aborted",
  "err_file_not_found",
  "err_access_denied",
  "err_out_of_memory",
  "err_insufficient_resources",
  "err_timed_out",
  // Node file-system errors from saving and reading files.
  "enospc",
  "eacces",
  "eperm",
  "ebusy",
  "enoent",
  "erofs",
  "emfile",
  // The operating system's print or dialog layer refused, with no code.
  "native",
  // Our own code threw, and nothing more specific is known.
  "app",
  // Import problems the person can fix in their data.
  "quantity",
  "row_limit",
  "table",
  // Rows whose barcode data, or format, would not make a barcode.
  "data",
] as const;
export type Reason = (typeof REASONS)[number];

const known = new Set<string>(REASONS);
const errno = new Set(["enospc", "eacces", "eperm", "ebusy", "enoent", "erofs", "emfile"]);

/**
 * Marks an error with its reason where it is thrown, so classification never
 * depends on matching English text that a translation or rewording could change.
 * Returns the same error so it reads as `throw tagFailure(Error("…"), "table")`;
 * the plain Error("…") call is kept because the locale scripts collect thrown
 * messages from exactly that shape.
 */
export function tagFailure<E extends Error>(error: E, reason: Reason): E {
  return Object.assign(error, { reason });
}

/**
 * Electron's print callback reports a failure as a bare word ("failed") with
 * no code. Main tags those with this name, which survives the trip over IPC
 * as part of the message ("…: NativeError: failed"), where a property would not.
 */
export const NATIVE_ERROR = "NativeError";

/** The reason for anything a step threw. Never free text: always one of REASONS. */
export function failureReason(e: unknown): Reason {
  const tagged = (e as { reason?: unknown } | null)?.reason;
  if (typeof tagged === "string" && known.has(tagged)) return tagged as Reason;

  // An error raised in this process still has its code.
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === "string") {
    const lower = code.toLowerCase();
    if (errno.has(lower)) return lower as Reason;
    const net = lower.replace(/^net::/, "");
    if (net.startsWith("err_") && known.has(net)) return net as Reason;
  }
  if (e instanceof Error && e.name === NATIVE_ERROR) return "native";

  // One raised in the main process arrives as text only: Electron sends the
  // message across IPC and drops every property. The codes in it are stable
  // identifiers (ENOSPC, ERR_FAILED), not prose, so reading them is safe.
  const text = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const net = text.match(/\b(?:net::)?(ERR_[A-Z_]+)\b/);
  if (net && known.has(net[1].toLowerCase())) return net[1].toLowerCase() as Reason;
  const fs = text.match(/\b(ENOSPC|EACCES|EPERM|EBUSY|ENOENT|EROFS|EMFILE)\b/);
  if (fs) return fs[1].toLowerCase() as Reason;
  if (new RegExp(`\\b${NATIVE_ERROR}: `).test(text)) return "native";
  return "app";
}

/**
 * The feedback entry a person sends from an error message, after reading it.
 *
 * It goes through the ordinary feedback API, marked in the title so the admin
 * page tells it apart from a suggestion, and always private: the message can
 * name a file on their computer. It holds the error text, the step, the reason
 * code, the version, the platform and whatever they chose to add — never file
 * contents, rows or images, which are not parameters here at all.
 */
export function errorReport(input: {
  step: Step;
  reason: Reason;
  message: string;
  version: string;
  platform: string;
  language: string;
  comment: string;
  email: string;
}) {
  // The server refuses control characters other than line breaks and tabs.
  const clean = (text: string, max: number) =>
    text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
  const comment = clean(input.comment, 1500);
  const text = [
    "Error report from the BarcodeMate desktop app, sent by the person who saw it.",
    "Step: " + input.step,
    "Reason code: " + input.reason,
    "App version: " + clean(input.version, 30),
    "System: " + clean(input.platform, 30),
    "Language: " + clean(input.language, 16),
    "Error: " + (clean(input.message, 3000) || "(no message)"),
    ...(comment ? ["", "Comment:", comment] : []),
  ].join("\n");
  return {
    title: `[Error report] ${input.step} · ${input.reason}`,
    text,
    nickname: "",
    email: clean(input.email, 254),
    visibility: "private",
    language: input.language,
    source: "desktop",
    version: input.version,
    consent: "feedback-v1",
    website: "",
  };
}
