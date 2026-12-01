import React from "react";
import { createRoot } from "react-dom/client";
import "../home/home.css";
import "./designer.css";
import { Designer } from "./Designer";
import { validateLabel } from "./core";
const root = document.getElementById("designer");
if (root) {
  const app = createRoot(root);
  const language = document.documentElement.lang || "en";
  const embedded = new URLSearchParams(location.search).get("batch") === "1" && window.parent !== window;
  if (embedded) {
    document.documentElement.classList.add("batch-designer-embedded");
    const receive = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== window.parent || event.data?.type !== "barcodemate:batch-edit") return;
      try {
        const label = validateLabel(event.data.label);
        const token = event.data.token;
        if (typeof token !== "string") return;
        window.removeEventListener("message", receive);
        // The batch's records come along as the label's rows, opened at the one the batch was showing.
        const row = Number.isSafeInteger(event.data.row) ? Math.min(Math.max(0, event.data.row), Math.max(0, label.rows.length - 1)) : 0;
        // Which kept template it is, and which label stock it is for, so saving records both.
        const kept = typeof event.data.template === 'string' ? event.data.template : undefined;
        const stock = typeof event.data.stock === 'string' ? event.data.stock.slice(0, 80) : undefined;
        app.render(<Designer language={language} initialLabel={label} initialRow={row} initialKept={kept} stock={stock} lockPaperSize lockResolution onApply={value => window.parent.postMessage({ type: 'barcodemate:batch-saved', token, label: value }, location.origin)} />);
      } catch { window.parent.postMessage({ type: 'barcodemate:batch-error' }, location.origin); }
    };
    window.addEventListener("message", receive);
    window.parent.postMessage({ type: "barcodemate:batch-ready" }, location.origin);
  } else app.render(<Designer language={language} />);
}
