import React, { useEffect, useRef, useState } from "react";
import { checkHttpPrinter, identifyHttpPrinter, printerHttpUrl, sendHttpPrinter, type HttpPrinterAddress } from "../warehouse/httpPrinter";
import { HTTP_PRINTER_STORE } from "../warehouse/WebZebraPrinter";
import { designText, type DesignKey } from "./i18n";

// The same printer as the warehouse and retail label pages: one address, kept in one place.
function savedAddress(): HttpPrinterAddress {
  try {
    const value = JSON.parse(localStorage.getItem(HTTP_PRINTER_STORE) || "{}");
    return { host: typeof value.host === "string" ? value.host : "", port: Number(value.port) || 80 };
  } catch {
    return { host: "", port: 80 };
  }
}
type Reach = "none" | "invalid" | "checking" | "reachable" | "zebra" | "unreachable";

/**
 * The printer this browser is connected to, and the button that sends to it.
 * `prepare` draws the labels and says how many there are, or throws with a
 * message to show; nothing is sent until the confirmation is answered.
 */
export function PrinterPanel({ language, count, summary, prepare, single }: {
  language: string;
  count: number;
  /** Resolution and size, as the confirmation states them. */
  summary: string;
  /** With a row, only that label is drawn. */
  prepare: (only?: number) => Promise<string[]>;
  /** Set (anew each time) to ask for one row to be sent; it still waits for the confirmation. */
  single?: { row: number; ask: number } | null;
}) {
  const t = (key: DesignKey, detail = "", limit = "") => designText(language, key, detail, limit);
  const [address, setAddress] = useState(savedAddress);
  const [reach, setReach] = useState<Reach>("none");
  const [asking, setAsking] = useState(false);
  /** The one row being asked about, or null for all of them. */
  const [only, setOnly] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const checking = useRef<AbortController | null>(null);
  let url = "";
  try {
    url = printerHttpUrl(address);
  } catch {
    // Shown as "invalid" below.
  }
  const check = () => {
    checking.current?.abort();
    if (!address.host.trim()) return setReach("none");
    if (!url) return setReach("invalid");
    const controller = new AbortController();
    checking.current = controller;
    setReach("checking");
    void (async () => {
      try {
        await checkHttpPrinter(address, controller.signal);
        if (controller.signal.aborted) return;
        setReach("reachable");
        if ((await identifyHttpPrinter(address, controller.signal)) === "zebra" && !controller.signal.aborted) setReach("zebra");
      } catch {
        if (!controller.signal.aborted) setReach("unreachable");
      }
    })();
  };
  useEffect(() => {
    try {
      if (address.host.trim()) localStorage.setItem(HTTP_PRINTER_STORE, JSON.stringify(address));
    } catch {
      // The address then lasts for this visit only.
    }
    setAsking(false);
    const timer = setTimeout(check, 500);
    return () => {
      clearTimeout(timer);
      checking.current?.abort();
    };
  }, [address.host, address.port]);

  const connected = reach === "reachable" || reach === "zebra";
  useEffect(() => {
    if (!single) return;
    root.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    if (busy) return;
    if (!connected) {
      setAsking(false);
      setResult({ ok: false, text: t("printerFirst") });
      return;
    }
    setResult(null);
    setOnly(single.row);
    setAsking(true);
  }, [single?.ask]);
  const send = async () => {
    setBusy(true);
    setResult(null);
    try {
      const jobs = await prepare(only ?? undefined);
      for (const job of jobs) await sendHttpPrinter(address, job);
      setResult({ ok: true, text: t("sent", String(only === null ? count : 1)) });
    } catch (error) {
      const known = error instanceof Error && error.name === "DesignNotice";
      setResult({ ok: false, text: known ? (error as Error).message : t("sendFailed") });
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  const status: Record<Reach, DesignKey> = { none: "printerNone", invalid: "printerInvalid", checking: "printerChecking", reachable: "printerReachable", zebra: "printerZebra", unreachable: "printerUnreachable" };

  return (
    <div className="ds-printer" data-testid="design-printer" ref={root}>
      <h2>{t("printer")}</h2>
      <p className="ds-printer-status" data-reach={reach} data-testid="design-printer-status" role="status">
        <span aria-hidden="true" className="ds-dot" />
        {connected && <strong>{url.replace("http://", "")} · </strong>}
        {t(status[reach])}
      </p>
      <div className="ds-four">
        <label>{t("printerAddress")}
          <input value={address.host} inputMode="decimal" placeholder="192.168.1.50" maxLength={15} data-testid="design-printer-host"
            onChange={(event) => setAddress({ ...address, host: event.target.value })} />
        </label>
        <label>{t("printerPort")}
          <input type="number" value={address.port} min={1} max={65535} data-testid="design-printer-port"
            onChange={(event) => setAddress({ ...address, port: Number(event.target.value) || 80 })} />
        </label>
        <button onClick={check} disabled={reach === "checking"}>{t("printerCheck")}</button>
      </div>
      <p className="hm-hint">{t("printerShared")}</p>
      {!asking && (
        <button className="hm-primary" disabled={!connected || busy} data-testid="design-send" onClick={() => { setResult(null); setOnly(null); setAsking(true); }}>
          {t("send")}{count > 1 ? ` (${count})` : ""}
        </button>
      )}
      {asking && (
        <div className="ds-confirm" role="alertdialog" aria-label={t("send")} data-testid="design-send-confirm">
          <p>{t("sendConfirm", `${url}/pstprnt`, String(only === null ? count : 1))}</p>
          {only !== null && <p data-testid="design-send-which"><strong>{t("sendWhich", String(only + 1), String(count))}</strong></p>}
          <p className="hm-hint">{summary}</p>
          <div className="hm-row ds-buttons">
            <button className="hm-primary" disabled={busy} data-testid="design-send-yes" onClick={() => void send()}>{t("sendYes")}</button>
            <button disabled={busy} onClick={() => setAsking(false)}>{t("cancel")}</button>
          </div>
        </div>
      )}
      {result && <p className={result.ok ? "hm-hint ds-sent" : "hm-status ds-issue"} role="status" data-testid="design-send-result">{result.text}</p>}
    </div>
  );
}
