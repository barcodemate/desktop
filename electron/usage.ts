/**
 * Anonymous usage counts.
 *
 * The app tells the person what it counts before it can be used, and sends
 * nothing until they have agreed to that notice. There is no setting that
 * keeps the app and switches counting off: the counts are how we learn that
 * anyone uses it, and which parts.
 *
 * What can be sent is fixed here rather than decided by whatever calls
 * track(): an event name and one value from a closed list, two short strings,
 * nothing else. Barcode content, names, file paths, imported rows, error text,
 * identifiers and timing never enter a payload, because there is no field
 * they could travel in.
 *
 * Every accepted payload is also appended to a local log the person can read
 * in the app, so the claim above is checkable rather than merely stated.
 *
 * app_cancel and app_fail both carry a step name and are deliberately separate:
 * closing a save dialog is a choice, a step that threw is a defect. Counting
 * both as one number made every cancellation look like a bug.
 *
 * app_fail_reason follows an app_fail with "<step>.<reason>", the reason taken
 * from the closed list in src/core/failure.ts. It says what kind of failure it
 * was (a full disk, a quantity that is not a number) without the error text.
 */

import { REASONS, STEPS as STEP_NAMES } from "../src/core/failure";

export const ENDPOINT = "https://barcodemate.com/api/usage";
export const EVENTS = [
  "app_start",
  "app_open",
  "app_generate",
  "app_import",
  "app_print",
  "app_export",
  "app_fail",
  "app_cancel",
  "app_fail_reason",
] as const;
export type UsageEvent = (typeof EVENTS)[number];

const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+$/;
const SOURCES = new Set(["csv", "xlsx", "paste", "library"]);
const TARGETS = new Set(["zpl", "system", "pdf"]);
const FILES = new Set(["png", "svg", "gif", "pdf", "zpl", "csv", "zip"]);
const STEPS = new Set<string>(STEP_NAMES);
const REASON_SET = new Set<string>(REASONS);
/** The parts of the app a person can open. Which one is in use is all app_open says. */
export const FEATURES = new Set(["design", "batch", "labels", "library", "scan", "home", "warehouse", "retail", "feedback"]);

/** The type a given event may carry. Anything else is refused before sending. */
export function allowed(event: string, type: string, formats: ReadonlySet<string>): boolean {
  if (typeof event !== "string" || typeof type !== "string" || type.length > 40) return false;
  switch (event) {
    case "app_start": return VERSION.test(type);
    case "app_open": return FEATURES.has(type);
    case "app_generate": return formats.has(type);
    case "app_import": return SOURCES.has(type);
    case "app_print": return TARGETS.has(type);
    case "app_export": return FILES.has(type);
    case "app_fail": return STEPS.has(type);
    case "app_cancel": return STEPS.has(type);
    case "app_fail_reason": {
      const [step, reason, ...rest] = type.split(".");
      return rest.length === 0 && STEPS.has(step) && REASON_SET.has(reason ?? "");
    }
    default: return false;
  }
}

export interface Sent { at: string; event: string; type: string }
export interface State { decided: boolean; enabled: boolean }

type Store = {
  read(name: string): Promise<any>;
  write(name: string, data: string): Promise<void>;
};

export class Usage {
  private state: State = { decided: false, enabled: false };
  private log: Sent[] = [];
  private loading?: Promise<void>;
  constructor(
    private store: Store,
    private formats: ReadonlySet<string>,
    private send: (body: string) => Promise<void>,
    private now: () => Date = () => new Date(),
  ) {}

  /**
   * Reads the stored answer once. Callers arriving while the first read is
   * still in flight await that same read: handing them the empty default
   * would look like an unanswered first run and ask all over again.
   */
  private load() {
    return (this.loading ??= this.read());
  }
  private async read() {
    try {
      const saved = await this.store.read("usage.json");
      // Only an agreement counts as an answer. A "no" saved by a version that
      // still offered one is treated as unanswered, so the notice is shown again.
      if (saved?.enabled === true) this.state = { decided: true, enabled: true };
      if (Array.isArray(saved?.log)) {
        this.log = saved.log
          .filter((row: any) => typeof row?.at === "string" && typeof row?.event === "string" && typeof row?.type === "string")
          .slice(-200);
      }
    } catch {
      /* A corrupt preference must not imply agreement: the notice is shown again. */
    }
  }
  private persist() {
    return this.store
      .write("usage.json", JSON.stringify({ enabled: this.state.enabled, log: this.log.slice(-200) }))
      .catch(() => {});
  }

  async current(): Promise<State> {
    await this.load();
    return { ...this.state };
  }
  /** Records that the person read the notice and agreed to it. */
  async accept(): Promise<State> {
    await this.load();
    this.state = { decided: true, enabled: true };
    await this.persist();
    return { ...this.state };
  }
  /** What this machine has actually sent, newest last, for the person to read. */
  async sent(): Promise<Sent[]> {
    await this.load();
    return this.log.slice();
  }
  async forget(): Promise<void> {
    await this.load();
    this.log = [];
    await this.persist();
  }

  /** Returns false when nothing was sent, for any reason. Never throws. */
  async track(event: string, type: string): Promise<boolean> {
    await this.load();
    if (!this.state.enabled) return false;
    if (!allowed(event, type, this.formats)) return false;
    const body = JSON.stringify({ event, type });
    if (body.length > 256) return false;
    try {
      await this.send(body);
    } catch {
      // Statistics must never interrupt the work, and a failure is not retried:
      // a queue would send later what the local record says was never sent.
      return false;
    }
    this.log.push({ at: this.now().toISOString(), event, type });
    this.log = this.log.slice(-200);
    void this.persist();
    return true;
  }
}

/** The one request this module makes. No cookies, no referrer, no identifiers. */
export async function post(body: string): Promise<void> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      // The app is not a browser and sends no Origin; this names it instead.
      "X-BarcodeMate-Desktop": "1",
    },
    body,
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(String(response.status));
}
