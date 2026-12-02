import messages from "./printCheck.json";
import { countingAllowed, printChecked, printFixed, type CheckWay, type FixReason, type TaskPage } from "./taskUsage";

/**
 * "Did the labels print right?" — one line under a finished print, on the website only.
 *
 * It never opens a dialog, takes the focus or stands in the way; it is asked at most once a day
 * on each page and stays put until answered or closed, so the visitor can fetch the labels first.
 * A "no" is not only for us: each reason comes with what the visitor can do about it, a button to
 * the setting on this page that does it, and then "did that fix it?".
 *
 * A visitor who asked not to be tracked is not asked: the answer would have nowhere to go.
 */
type Key = keyof (typeof messages)["en"];
const ASKED = "barcodemate.print-check.v1";
const REASONS = [["offset", "no_offset"], ["size", "no_size"], ["scan", "no_scan"], ["blank", "no_print"], ["other", "no_other"]] as const;

/** What to say for each reason, by how the labels went out, and which setting on the page helps. */
function help(reason: FixReason, way: CheckWay): { says: Key[]; go?: ["offset" | "paper", Key] } {
  const direct = way !== "system";
  switch (reason) {
    case "offset": return { says: direct ? ["offsetHelp", "zebraCalibrate"] : ["offsetHelp"], go: ["offset", "goOffset"] };
    case "size": return { says: [direct ? "sizeHelpDirect" : "sizeHelpSystem"], go: ["paper", "goPaper"] };
    case "scan": return { says: ["scanHelp"], go: ["paper", "goPaper"] };
    case "blank": return { says: [way === "http" ? "blankHttp" : way === "ble" ? "blankBle" : "blankSystem"] };
  }
}

/** Brings a setting on this page into view: opens what folds it away, scrolls to it, puts the cursor in it. */
function goTo(target: string) {
  const mark = document.querySelector<HTMLElement>(`[data-fix="${target}"]`);
  if (!mark) return false;
  for (let fold = mark.closest("details"); fold; fold = fold.parentElement?.closest("details") ?? null) fold.open = true;
  const field = mark.matches("input, select, textarea") ? mark : mark.querySelector<HTMLElement>("input, select, textarea");
  mark.scrollIntoView({ behavior: "smooth", block: "center" });
  (field ?? mark).focus({ preventScroll: true });
  return true;
}

const today = () => new Date().toLocaleDateString("sv"); // The visitor's own date, as YYYY-MM-DD.
function askedToday(page: TaskPage) {
  try { return (JSON.parse(localStorage.getItem(ASKED) || "{}") as Record<string, string>)[page] === today(); }
  catch { return false; }
}
function remember(page: TaskPage) {
  try {
    const asked = JSON.parse(localStorage.getItem(ASKED) || "{}") as Record<string, string>;
    localStorage.setItem(ASKED, JSON.stringify({ ...asked, [page]: today() }));
  } catch { /* Without storage it may be asked again on the next visit; nothing more. */ }
}

export function offerPrintCheck(host: HTMLElement | null, page: TaskPage, way: CheckWay, language = document.documentElement.lang) {
  if (!host || !countingAllowed() || askedToday(page)) return;
  const words = (messages as Record<string, Record<Key, string>>)[language] ?? messages.en;
  const t = (key: Key) => words[key] || messages.en[key];
  host.querySelector(":scope > .print-check")?.remove();
  remember(page);
  printChecked(page, way, "shown");

  const box = document.createElement("div");
  box.className = "print-check";
  box.setAttribute("role", "group");
  box.dataset.testid = "print-check";
  const button = (text: string, act: () => void, label?: string) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = text; b.addEventListener("click", act);
    if (label) b.setAttribute("aria-label", label);
    return b;
  };
  const line = (text: string, className = "") => {
    const span = document.createElement("span");
    span.textContent = text;
    if (className) span.className = className;
    return span;
  };
  const row = (...children: HTMLElement[]) => {
    const span = document.createElement("span");
    span.className = "print-check-answers";
    span.append(...children);
    return span;
  };
  const question = line(t("question"));
  question.id = `print-check-${page}`;
  box.setAttribute("aria-labelledby", question.id);
  const close = button("×", () => box.remove(), t("close"));
  close.className = "print-check-close";
  const feedback = () => {
    const launcher = document.getElementById("feedback-launcher") as HTMLButtonElement | null;
    if (launcher && !launcher.hidden) return button(t("feedback"), () => launcher.click());
    const link = document.createElement("a");
    link.href = `/${language}/feedback/`; link.textContent = t("feedback");
    return link;
  };
  const end = (text: Key, withFeedback: boolean) => {
    box.replaceChildren(line(t(text)), ...(withFeedback ? [feedback()] : []), close);
  };

  const offerFix = (reason: FixReason) => {
    const { says, go } = help(reason, way);
    const advice = document.createElement("div");
    advice.className = "print-check-help";
    for (const key of says) advice.append(line(t(key), "print-check-say"));
    const actions: HTMLElement[] = [];
    if (go && document.querySelector(`[data-fix="${go[0]}"]`)) actions.push(button(t(go[1]), () => goTo(go[0])));
    box.replaceChildren(advice, ...(actions.length ? [row(...actions)] : []), line(t("fixedQuestion")),
      row(button(t("fixed"), () => { printFixed(page, reason, true); end("glad", false); }),
        button(t("notFixed"), () => { printFixed(page, reason, false); end("thanks", true); })),
      close);
  };

  box.append(question, row(
    button(t("yes"), () => { printChecked(page, way, "yes"); end("thanks", false); }),
    button(t("no"), () => {
      printChecked(page, way, "no");
      question.textContent = t("why");
      box.replaceChildren(question, row(...REASONS.map(([key, answer]) => button(t(key), () => {
        printChecked(page, way, answer);
        if (key === "other") end("thanks", true);
        else offerFix(key);
      }))), close);
    }),
  ), close);
  host.append(box);
}
