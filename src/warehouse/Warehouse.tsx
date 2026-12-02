import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  newWarehouse,
  newRetail,
  newShopify,
  validateProject,
  renderWarehouse,
  sampleProject,
  labelSymbol,
  parseImport,
  importItems,
  shelfItems,
  presets,
  normalizePaper,
  paperMargins,
  setOppositeMargin,
  STORE,
  WarehouseError,
  type WarehouseProject,
  type Paper,
  validPaper,
  type Item,
} from "./core";
import { RETAIL_STORE, printableItems } from "../retail/model";
import { retailText, type RetailKey } from "../retail/i18n";
import { RetailEditor, retailSample } from "../retail/RetailEditor";
import { SHOPIFY_STORE, shopifySample } from "../retail/shopify";
import { RackDiagram } from "./RackDiagram";
import { PrinterIcon } from "./PrinterIcon";
import { StockIcon } from "./StockIcon";
import {
  homeSheet,
  printerModels,
  stockOf,
  stocks,
  type StockGroup,
} from "./stock";
import { ZebraPrinter } from "./ZebraPrinter";
import { printerHttpUrl } from "./httpPrinter";
import { PrinterLinkDialog } from "./PrinterLinkDialog";
import { HTTP_PRINTER_STORE } from "./WebZebraPrinter";
import { taskPage, taskImported, taskOutput, taskFailed } from "../web/taskUsage";
import { offerPrintCheck } from "../web/printCheck";
import { checkedDocument, createZpl } from "./output";
import { text, type WarehouseKey } from "./i18n";
import { isRTL, type HomeKey } from "../home/i18n";
import { AdjustmentInput } from "../home/AdjustmentInput";
import type { DesktopAPI } from "../bridge";
import "../home/home.css";
import "./warehouse.css";
const MIN_EDITOR_WIDTH = 360;
const sample =
  "code,name,location,copies\n000123,Widget,A-01-01,2\nSKU-002,Box,A-01-02,1\n";
export function Warehouse({
  language,
  desktop,
  retail: plainRetail = false,
  shopify = false,
  heading,
  description,
}: {
  language: string;
  desktop?: DesktopAPI;
  retail?: boolean;
  // The Shopify entry is the retail tool with its own list, sizes and import.
  shopify?: boolean;
  heading?: string;
  description?: string;
}) {
  const retail = plainRetail || shopify;
  const t = (key: WarehouseKey | HomeKey | RetailKey) =>
    retail
      ? retailText(language, key)
      : text(language, key as WarehouseKey | HomeKey);
  const store = shopify ? SHOPIFY_STORE : retail ? RETAIL_STORE : STORE;
  const LAYOUT_VERSION = `${store}.layout-version`;
  const SCREEN_SCALE = `${store}.screen-scale.v1`;
  const EDITOR_WIDTH = `${store}.editor-width.v1`;
  const newProject = () =>
    shopify
      ? newShopify(language)
      : retail
        ? newRetail(language, t("sampleName"))
        : newWarehouse();
  const loadError = useRef(false);
  const filename = shopify
    ? "BarcodeMate-shopify"
    : retail
      ? "BarcodeMate-retail"
      : "BarcodeMate-warehouse";
  // Free layout starts on the paper chosen here, named after the stock.
  const ownDesign = (p: WarehouseProject) => {
    const stock = stockOf(p)?.name ?? "";
    const query = new URLSearchParams({
      paper: `${p.paper.width}x${p.paper.height}`,
      dpi: String(p.printer === "zebra" ? p.dpi : 300),
      ...(stock && { stock }),
    });
    return `/${language}/design/?${query}`;
  };
  const [incomingRetail, setIncomingRetail] = useState<{ text: string } | null>(
    null,
  );
  const [project, setProject] = useState<WarehouseProject>(loadProject);
  // A ?printer=<ip> link only proposes an address. Nothing is adopted until the
  // connection dialog has shown what answers there and the user accepts it.
  const [linkedHost, setLinkedHost] = useState(() => {
    if (desktop) return "";
    try {
      const host = new URLSearchParams(window.location.search)
        .get("printer")
        ?.trim();
      if (!host) return "";
      printerHttpUrl({ host, port: 80 });
      return host;
    } catch {
      return "";
    }
  });
  const [printerEpoch, setPrinterEpoch] = useState(0);
  // Optional companions of ?printer=: &label=102x152 (mm) and &dpi=203|300|600,
  // so a bookmark can carry the stock loaded in that printer.
  const [linkedSetup] = useState(() => {
    const setup: { paper?: Paper; dpi?: number } = {};
    if (desktop) return setup;
    try {
      const query = new URLSearchParams(window.location.search);
      const size = /^(\d{1,3}(?:\.\d)?)[x×*](\d{1,3}(?:\.\d)?)$/i.exec(
        query.get("label")?.trim() ?? "",
      );
      if (size)
        setup.paper = validPaper({
          medium: "roll",
          pageWidth: +size[1],
          pageHeight: +size[2],
          width: +size[1],
          height: +size[2],
          columns: 1,
          rows: 1,
          left: 0,
          top: 0,
          gapX: 0,
          gapY: 0,
        });
      const dpi = Number(query.get("dpi"));
      if (dpi === 203 || dpi === 300 || dpi === 600) setup.dpi = dpi;
    } catch {}
    return setup;
  });
  function loadProject(): WarehouseProject {
    try {
      const v = localStorage.getItem(store);
      if (v) {
        const saved = validateProject(JSON.parse(v));
        if ((saved.schema === "barcodemate-retail-1") !== retail)
          throw new WarehouseError("retailInvalid");
        // Upgrade the old built-in 102×152 two-row layout once. Subsequent
        // deliberate custom dimensions remain untouched, including after reload.
        const oldPreset = { ...presets["roll-102x152"], height: 50, top: 0 };
        if (
          !retail &&
          localStorage.getItem(LAYOUT_VERSION) !== "2" &&
          saved.printer !== "office" &&
          Object.entries(oldPreset).every(
            ([key, value]) => saved.paper[key as keyof Paper] === value,
          )
        )
          saved.paper = { ...presets["roll-102x152"] };
        return saved;
      }
    } catch {
      if (retail) loadError.current = true;
    }
    return newProject();
  }
  const [storageBlocked, setStorageBlocked] = useState(loadError.current);
  const [page, setPage] = useState(0),
    [listPage, setListPage] = useState(0),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [stored, setStored] = useState(false);
  const [sequence, setSequence] = useState({
    zone: "A",
    start: 1,
    racks: 1,
    levels: 3,
    bins: 4,
  });
  const [csv, setCsv] = useState(""),
    [table, setTable] = useState<string[][]>([]),
    [header, setHeader] = useState(true),
    [map, setMap] = useState({ code: 0, name: 1, location: 2, copies: 3 });
  const [customPaper, setCustomPaper] = useState(false);
  const [settingsHidden, setSettingsHidden] = useState(false);
  const [wide, setWide] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(
    null,
  );
  const [gridWidth, setGridWidth] = useState(0);
  const [editorWidth, setEditorWidth] = useState<number | null>(() => {
    try {
      const saved = Number(localStorage.getItem(EDITOR_WIDTH));
      return Number.isFinite(saved) && saved >= MIN_EDITOR_WIDTH ? saved : null;
    } catch {
      return null;
    }
  });
  // Keep room for the preview while retaining the preferred width on smaller screens.
  const maxEditorWidth = Math.max(MIN_EDITOR_WIDTH, gridWidth - 380);
  const clampEditorWidth = (width: number) =>
    Math.round(Math.min(maxEditorWidth, Math.max(MIN_EDITOR_WIDTH, width)));
  const displayedEditorWidth = clampEditorWidth(
    editorWidth ?? (gridWidth - 20) / 2,
  );
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    const resize = () => setGridWidth(el.clientWidth);
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    try {
      if (editorWidth === null) localStorage.removeItem(EDITOR_WIDTH);
      else localStorage.setItem(EDITOR_WIDTH, String(editorWidth));
    } catch {}
  }, [editorWidth]);
  const paperSettings = useRef<HTMLDetailsElement>(null);
  useEffect(() => setCustomPaper(false), [project.paper]);
  const frame = useRef<HTMLIFrameElement>(null),
    surface = useRef<HTMLDivElement>(null),
    backup = useRef<HTMLInputElement>(null),
    csvFile = useRef<HTMLInputElement>(null),
    // Where "did the labels print right?" appears after a print, on the website.
    answerHost = useRef<HTMLDivElement>(null),
    last = useRef<ReturnType<typeof renderWarehouse> | null>(null);
  const undo = useRef<WarehouseProject[]>([]);
  const [undoCount, setUndoCount] = useState(0);
  const [scale, setScale] = useState(0.8),
    [metricsError, setMetricsError] = useState("");
  const [screenScale, setScreenScale] = useState<number | null>(() => {
    try {
      const saved = Number(localStorage.getItem(SCREEN_SCALE));
      return saved >= 0.05 && saved <= 4 ? saved : null;
    } catch {
      return null;
    }
  });
  const displayScale = screenScale ?? scale;
  useEffect(() => {
    try {
      if (screenScale === null) localStorage.removeItem(SCREEN_SCALE);
      else localStorage.setItem(SCREEN_SCALE, String(screenScale));
    } catch {}
  }, [screenScale]);
  const fail = (e: unknown) => {
    const key =
      e instanceof WarehouseError
        ? e.key
        : e instanceof Error
          ? Object.keys({
              connectionError: 1,
              sendError: 1,
              deviceMismatch: 1,
              sizeError: 1,
              invalid: 1,
            }).find((k) => e.message.includes(k))
          : "invalid";
    return (
      t(
        (retail && (!key || key === "invalid")
          ? "retailInvalid"
          : key || "invalid") as WarehouseKey | RetailKey,
      ) + (e instanceof WarehouseError && e.detail ? ` · ${e.detail}` : "")
    );
  };
  const change = (next: WarehouseProject) => {
    undo.current = [...undo.current.slice(-19), project];
    setUndoCount(undo.current.length);
    setProject(next);
    setNotice("");
  };
  const patch = (part: Partial<WarehouseProject>) =>
    change({ ...project, ...part });
  const updatePaper = (part: Partial<Paper>) =>
    patch({ paper: { ...project.paper, ...part }, start: 0 });
  const margins = paperMargins(project.paper);
  const updateItems = (items: Item[]) =>
    patch({ lists: { ...project.lists, [project.mode]: items } });
  const rows = project.lists[project.mode];
  useEffect(() => {
    setListPage((p) =>
      Math.min(p, Math.max(0, Math.ceil(rows.length / 20) - 1)),
    );
  }, [rows.length]);
  const result = useMemo(() => {
    try {
      const view = renderWarehouse(project, page);
      last.current = view;
      return { view, error: view.errors[0] ? fail(view.errors[0]) : "" };
    } catch (e) {
      return { view: last.current, error: fail(e) };
    }
  }, [project, page, language]);
  const view = result.view;
  const firstSymbol = useMemo(() => {
    try {
      const p = validateProject(project);
      const item = printableItems(p)[0];
      return item ? labelSymbol(item, p) : null;
    } catch {
      return null;
    }
  }, [project]);
  const singleRowRoll = view?.paper.medium === "roll" && view.paper.rows === 1;
  // An iframe's viewport uses whole CSS pixels. Round up so fractional mm sizes
  // cannot trigger a scrollbar that then steals space from the other axis.
  const previewWidth = Math.ceil(((view?.displayWidth ?? 0) * 96) / 25.4);
  const previewHeight = Math.ceil(((view?.displayHeight ?? 0) * 96) / 25.4);
  const adjustScreenWidth = (pixels: number) => {
    if (!previewWidth) return;
    setScreenScale((current) =>
      Math.min(4, Math.max(0.05, (current ?? scale) + pixels / previewWidth)),
    );
  };
  useEffect(() => {
    setStored(false);
    if (storageBlocked) return;
    try {
      const value = validateProject(project);
      localStorage.setItem(store, JSON.stringify(value));
      localStorage.setItem(LAYOUT_VERSION, "2");
      setStored(true);
    } catch (e) {
      if (!(e instanceof WarehouseError)) setNotice(t("storageError"));
    }
  }, [project, storageBlocked]);
  useEffect(() => {
    setPage(0);
    setListPage(0);
  }, [project.mode]);
  useEffect(() => {
    setPage(0);
  }, [project.paper]);
  useEffect(() => {
    setMetricsError("");
  }, [view?.html]);
  useEffect(() => {
    const el = surface.current;
    if (!el || !view) return;
    const resize = () => {
      const heightLimit = parseFloat(getComputedStyle(el).maxHeight) - 32;
      setScale(
        Math.min(
          1.15,
          Math.max(0.01, (el.clientWidth - 32) / previewWidth),
          view.paper.medium === "roll"
            ? Math.max(0.01, heightLimit / previewHeight)
            : Infinity,
        ),
      );
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    window.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, [previewWidth, previewHeight, view?.paper.medium]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setNotice("");
    try {
      await action();
    } catch (e) {
      setNotice(fail(e));
    } finally {
      setBusy(false);
    }
  };
  // Anonymous counts, in the desktop app only: that a step happened, never
  // what was on the labels. The main process refuses anything off its list.
  const count = (event: string, type: string) => {
    void desktop?.usage.track(event, type).catch(() => {});
  };
  const save = async (name: string, content: string, extension: string) => {
    if (desktop) {
      const saved = await desktop.saveFile({
        name,
        bytes: new TextEncoder().encode(content),
        extension,
      });
      if (extension === "zpl") count(saved ? "app_export" : "app_cancel", saved ? "zpl" : "export");
      return;
    }
    const url = URL.createObjectURL(
      new Blob([content], {
        type:
          extension === "json"
            ? "application/json"
            : "text/plain;charset=utf-8",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    const page = taskPage();
    if (page && extension === "zpl") taskOutput(page, "zpl");
  };
  const print = (scope: "one" | "all" = "all") =>
    run(async () => {
      const { frame: check, view: output } = await checkedDocument(
        scope === "one" ? sampleProject(project) : project,
      ).catch((error) => {
        const page = taskPage();
        if (page) taskFailed(page, "export_failed");
        throw error;
      });
      try {
        if (desktop) {
          const done = await desktop.print({
            html: output.html,
            width: output.paper.pageWidth,
            height: output.paper.pageHeight,
            pdf: false,
            name: filename,
          });
          count(done ? "app_print" : "app_cancel", done ? "system" : "print");
        } else {
          check.contentWindow!.focus();
          check.contentWindow!.print();
          const page = taskPage();
          if (page) {
            taskOutput(page, "print_dialog");
            offerPrintCheck(answerHost.current, page, "system", language);
          }
        }
      } finally {
        setTimeout(() => check.remove(), desktop ? 0 : 60000);
      }
    });
  const pdf = () => {
    if (!desktop) return print();
    return run(async () => {
      const { frame: check, view: output } = await checkedDocument(project);
      try {
        const done = await desktop.print({
          html: output.html,
          width: output.paper.pageWidth,
          height: output.paper.pageHeight,
          pdf: true,
          name: filename,
        });
        count(done ? "app_print" : "app_cancel", done ? "pdf" : "print");
      } finally {
        check.remove();
      }
    });
  };
  useEffect(() => {
    const listener = (event: Event) => {
      if (busy) return;
      const action = (event as CustomEvent<string>).detail;
      if (action === "print") void print();
      if (action === "save")
        void run(() =>
          save(
            `${filename}.json`,
            JSON.stringify(validateProject(project), null, 2),
            "json",
          ),
        );
      if (action === "open") backup.current?.click();
      if (action === "import") csvFile.current?.click();
      if (action === "new") {
        setStorageBlocked(false);
        change(newProject());
      }
      if (action === "undo") {
        const previous = undo.current.pop();
        if (previous) {
          setProject(previous);
          setUndoCount(undo.current.length);
        }
      }
    };
    window.addEventListener(
      retail ? "retail-menu" : "warehouse-menu",
      listener,
    );
    return () =>
      window.removeEventListener(
        retail ? "retail-menu" : "warehouse-menu",
        listener,
      );
  });
  const stage = (input: string) => {
    try {
      const parsed = parseImport(input);
      if (!parsed.length) {
        const page = taskPage();
        if (page) taskFailed(page, "import_empty");
        throw new WarehouseError("importError");
      }
      const page = taskPage();
      if (page) taskImported(page);
      setCsv(input);
      setTable(parsed);
      setMap({
        code: 0,
        name: parsed[0].length > 1 ? 1 : -1,
        location: parsed[0].length > 2 ? 2 : -1,
        copies: parsed[0].length > 3 ? 3 : -1,
      });
      setNotice("");
    } catch (e) {
      setTable([]);
      setNotice(fail(e));
    }
  };
  const closePrinterLink = (use: boolean) => {
    const location = new URL(window.location.href);
    for (const key of ["printer", "label", "dpi"])
      location.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", location);
    if (use) {
      try {
        localStorage.setItem(
          HTTP_PRINTER_STORE,
          JSON.stringify({ host: linkedHost, port: 80 }),
        );
      } catch {}
      const office = project.printer === "office";
      const paper =
        linkedSetup.paper ?? (office ? { ...presets["roll-1"] } : undefined);
      const dpi = linkedSetup.dpi ?? (office ? 300 : undefined);
      if (paper || dpi || project.printer !== "zebra")
        patch({
          printer: "zebra",
          ...(paper && { paper, start: 0, offsetX: 0, offsetY: 0 }),
          ...(dpi && { dpi }),
        });
      // Remount the panel so it picks the accepted address up from storage.
      setPrinterEpoch((n) => n + 1);
    }
    setLinkedHost("");
  };
  const selectPrinter = (
    printer: "office" | "thermal" | "zebra",
    model = project.model,
  ) => {
    const chosen = { printer, model: model || undefined };
    if (printer === project.printer && chosen.model === project.model) return;
    const picked = printerModels.find((m) => m.id === chosen.model);
    const load = (key: string) => ({
      paper: { ...presets[key] },
      stock: key,
      start: 0,
      offsetX: 0,
      offsetY: 0,
    });
    if ((printer === "office") === (project.printer === "office")) {
      // A newly picked model brings its usual stock, unless the roll already
      // loaded is one it takes. Otherwise rolls stay put between label
      // printers.
      const current = stockOf(project);
      return patch(
        printer === "thermal" &&
          picked &&
          chosen.model !== project.model &&
          !(current && picked.groups.includes(current.group))
          ? { ...chosen, ...load(picked.paper) }
          : chosen,
      );
    }
    patch({
      ...chosen,
      ...load(
        printer === "office"
          ? homeSheet()
          : printer === "thermal" && picked
            ? picked.paper
            : shopify
              ? "label-54x25"
              : "roll-1",
      ),
      dpi: 300,
    });
  };
  const stock = stockOf(project);
  const sheet =
    project.paper.pageWidth > 213 && project.paper.pageWidth < 219
      ? "letter"
      : "a4";
  const model = printerModels.find((m) => m.id === project.model);
  const rollGroups: StockGroup[] = ["dymo", "brother", "inch", "multi"];
  const preferred: StockGroup[] =
    project.printer === "zebra" ? ["inch", "multi"] : (model?.groups ?? []);
  const paperGroups: StockGroup[] =
    project.printer === "office"
      ? [sheet]
      : [...preferred, ...rollGroups.filter((g) => !preferred.includes(g))];
  const round = (n: number) => Math.round(n * 10) / 10;
  const stockLabel = (s: (typeof stocks)[number]) => {
    const p = s.paper;
    const count = p.columns * p.rows;
    const name =
      s.key === "roll-102x152"
        ? `102 × 152 mm · ${t("twoRows")}`
        : s.group === "multi"
          ? `${t("roll")} · ${p.columns} ${t("across")}`
          : s.name;
    if (/^[\d.]+ × [\d.]+ mm$/.test(name)) return name;
    return `${name}${p.medium === "sheet" ? ` · ${t("perSheet").replace("{n}", String(count))}` : ""} · ${round(p.width)} × ${round(p.height)} mm`;
  };
  // Genuine stock that is dear per label: say so, and whether this printer
  // leaves the owner any choice.
  const cost =
    stock?.cents && !customPaper
      ? project.printer === "thermal" && model?.locked
        ? "locked"
        : project.printer === "thermal" && model?.open
          ? "open"
          : "plain"
      : "";
  const num = (
    key: string,
    label: string,
    value: number,
    onChange: (n: number) => void,
    unit = "",
  ) => (
    <label key={key}>
      {label}
      {unit && ` (${unit})`}
      <span data-field={key} data-fix={key === "offsetX" ? "offset" : undefined}>
        <AdjustmentInput
          value={value}
          onChange={onChange}
          integer={[
            "start",
            "racks",
            "levels",
            "bins",
            "columns",
            "rows",
            "skip",
            "port",
            "moduleDots",
          ].includes(key)}
        />
      </span>
    </label>
  );
  const disabled =
    busy || storageBlocked || !view?.total || !!result.error || !!metricsError;
  const inspectPreview = async () => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    await doc.fonts.ready;
    if (doc !== frame.current?.contentDocument) return;
    const overflow = [...doc.querySelectorAll<SVGGraphicsElement>(".ink")].some(
      (el) => {
        const r = el.getBoundingClientRect(),
          b = el.closest(".label")!.getBoundingClientRect();
        return (
          r.left < b.left - 0.5 ||
          r.right > b.right + 0.5 ||
          r.top < b.top - 0.5 ||
          r.bottom > b.bottom + 0.5
        );
      },
    );
    setMetricsError(overflow ? t("barcodeError") : "");
  };
  return (
    <section
      className="hm-root wh-root"
      data-wide={!desktop && wide}
      dir={isRTL(language) ? "rtl" : "ltr"}
    >
      <div className="hm-heading">
        <div>
          <p className="hm-eyebrow">BARCODEMATE</p>
          <div className="wh-heading-title">
            {!desktop && (
              <button
                type="button"
                className="wh-width-toggle"
                onClick={() => setWide((value) => !value)}
                aria-pressed={wide}
                aria-label={t(wide ? "standardWidth" : "fullWidth")}
                title={t(wide ? "standardWidth" : "fullWidth")}
              >
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 4v16M21 4v16" />
                  <path
                    d={
                      wide
                        ? "M5 12h5m-3-3 3 3-3 3m12-3h-5m3-3-3 3 3 3"
                        : "M10 12H5m3-3-3 3 3 3m6-3h5m-3-3 3 3-3 3"
                    }
                  />
                </svg>
              </button>
            )}
            <h1>{heading ?? t(retail ? "supermarket" : "warehouse")}</h1>
          </div>
          <p>
            {description ??
              t(retail ? "supermarketDescription" : "warehouseDescription")}
          </p>
        </div>
        <div className="hm-actions">
          <span className="hm-autosave">{stored ? t("local") : ""}</span>
          <button
            disabled={busy || !undoCount}
            onClick={() => {
              const prev = undo.current.pop();
              if (prev) {
                setProject(prev);
                setUndoCount(undo.current.length);
                setNotice("");
              }
            }}
          >
            {t("undo")}
          </button>
          <details className="hm-backup">
            <summary>{t("backup")}</summary>
            <div className="hm-backup-options">
              <button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await save(
                      `${filename}.json`,
                      JSON.stringify(validateProject(project), null, 2),
                      "json",
                    );
                  })
                }
              >
                {t("save")}
              </button>
              <button disabled={busy} onClick={() => backup.current?.click()}>
                {t("open")}
              </button>
            </div>
          </details>
        </div>
      </div>
      <input
        hidden
        type="file"
        ref={backup}
        accept=".json,application/json"
        data-testid={retail ? "retail-backup" : "warehouse-backup"}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f)
            void run(async () => {
              if (f.size > (retail ? 8_000_000 : 2_000_000))
                throw new WarehouseError("sizeError");
              const restored = validateProject(JSON.parse(await f.text()));
              if ((restored.schema === "barcodemate-retail-1") !== retail)
                throw new WarehouseError(retail ? "retailInvalid" : "invalid");
              setStorageBlocked(false);
              change(restored);
            });
        }}
      />
      <input
        hidden
        type="file"
        ref={csvFile}
        accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
        data-testid={retail ? "retail-csv" : "warehouse-csv"}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f)
            void run(async () => {
              // A Shopify export carries every product description.
              const page = taskPage();
              if (f.size > (shopify ? 20_000_000 : 2_000_000)) {
                if (page) taskFailed(page, "import_unreadable");
                throw new WarehouseError("importError");
              }
              const input = await f.text();
              if (retail && page) taskImported(page);
              if (retail) setIncomingRetail({ text: input });
              else stage(input);
            });
        }}
      />
      {storageBlocked && (
        <p className="wh-error" role="alert">
          {t("retailSavedError")}{" "}
          <button
            onClick={() => {
              setStorageBlocked(false);
              change(newProject());
            }}
          >
            {t("startNew")}
          </button>
        </p>
      )}
      {notice && (
        <p className="wh-notice" role="status">
          {notice}
        </p>
      )}
      <section className="wh-step wh-printers">
        <h2 id="wh-printer-heading">01 · {t("printer")}</h2>
        <fieldset disabled={busy} aria-labelledby="wh-printer-heading">
          <div className="wh-printer-options">
            {(["office", "thermal", "zebra"] as const).map((kind) => {
              const selected = project.printer === kind;
              return (
                <div
                  key={kind}
                  className={`wh-printer-card wh-printer-${kind}`}
                  data-selected={selected}
                >
                  <button
                    type="button"
                    aria-pressed={selected}
                    data-printer={kind}
                    onClick={() => selectPrinter(kind)}
                  >
                    <PrinterIcon thermal={kind !== "office"} />
                    <span className="wh-printer-copy">
                      <strong>
                        {t(
                          kind !== "zebra"
                            ? kind
                            : desktop
                              ? "zebraDirect"
                              : "zebraDirectWeb",
                        )}
                      </strong>
                      <span>
                        {t(`${kind}Help`)
                          .split(" · ")
                          .map((line, index) => (
                            <span key={index}>{line}</span>
                          ))}
                      </span>
                    </span>
                  </button>
                  <StockIcon kind={kind} />
                  {kind === "thermal" && (
                    <label className="wh-protocol">
                      {t("printerModel")}
                      <select
                        data-testid="warehouse-model"
                        disabled={busy}
                        value={project.model ?? ""}
                        // Reaching for the model list already says "label
                        // printer": choose the card, so keeping the model
                        // shown first (which fires no change event) still
                        // selects it.
                        onPointerDown={() => selectPrinter("thermal")}
                        onChange={(e) => {
                          selectPrinter("thermal", e.target.value);
                        }}
                      >
                        <option value="">{t("anyModel")}</option>
                        {printerModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              );
            })}
          </div>
          {linkedHost && (
            <PrinterLinkDialog
              language={language}
              host={linkedHost}
              onClose={closePrinterLink}
            />
          )}
          {project.printer === "zebra" && (
            <ZebraPrinter
              key={printerEpoch}
              language={language}
              desktop={desktop}
              project={project}
              disabled={
                storageBlocked ||
                !view?.total ||
                !!result.error ||
                !!metricsError
              }
              run={run}
              usePaper={(paper) =>
                patch({ paper, start: 0, offsetX: 0, offsetY: 0 })
              }
              onSent={() => setNotice(t("sent"))}
            />
          )}
        </fieldset>
      </section>
      <div
        className="wh-grid"
        ref={grid}
        data-settings-hidden={settingsHidden}
        style={
          {
            "--wh-editor-width": `${displayedEditorWidth}px`,
          } as React.CSSProperties
        }
      >
        <aside className="wh-preview-panel">
          <div className="wh-preview-heading">
            <h2>{t("preview")}</h2>
            <span>
              {view?.total ?? 0} {t("label")} ·{" "}
              {view?.paper.medium === "roll"
                ? `${view.paper.columns} ${t("across")} · ${view.paper.width} × ${view.paper.height}`
                : `${view?.paper.pageWidth} × ${view?.paper.pageHeight}`}{" "}
              mm
            </span>
          </div>
          <div className="wh-panel">
            <div className="wh-screen-controls">
              <div className="wh-screen-width">
                <button
                  type="button"
                  className="wh-layout-toggle"
                  aria-label={t(settingsHidden ? "twoColumns" : "oneColumn")}
                  title={t(settingsHidden ? "twoColumns" : "oneColumn")}
                  aria-expanded={!settingsHidden}
                  aria-controls="warehouse-settings"
                  onClick={() => setSettingsHidden((hidden) => !hidden)}
                >
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="3" y="4" width="18" height="16" rx="2" />
                    {settingsHidden ? (
                      <>
                        <path d="M10 4v16" />
                        <path
                          d="M5 5h4v14H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z"
                          fill="currentColor"
                          fillOpacity="0.14"
                          stroke="none"
                        />
                      </>
                    ) : (
                      <rect
                        x="6"
                        y="7"
                        width="12"
                        height="10"
                        rx="0.5"
                        fill="currentColor"
                        fillOpacity="0.14"
                        stroke="none"
                      />
                    )}
                  </svg>
                </button>
                <span>
                  {t("screenWidth")} · {Math.round(previewWidth * displayScale)}{" "}
                  px
                </span>
              </div>
              <button
                type="button"
                aria-label={t("screenNarrower")}
                disabled={!view}
                onClick={() => adjustScreenWidth(-1)}
              >
                −
              </button>
              <button
                type="button"
                aria-label={t("screenWider")}
                disabled={!view}
                onClick={() => adjustScreenWidth(1)}
              >
                +
              </button>
              <button type="button" onClick={() => setScreenScale(null)}>
                {t("screenFit")}
              </button>
            </div>
            <p className="hm-hint" id="warehouse-screen-help">
              {t("screenHelp")}
            </p>
            <div
              className={`wh-preview${view?.paper.medium === "roll" ? " wh-preview-roll" : ""}`}
              ref={surface}
              role="group"
              tabIndex={0}
              aria-label={t("screenPreview")}
              aria-describedby="warehouse-screen-help"
              onClick={(e) => e.currentTarget.focus({ preventScroll: true })}
              onKeyDown={(e) => {
                if (
                  e.target !== e.currentTarget ||
                  e.altKey ||
                  e.ctrlKey ||
                  e.metaKey
                )
                  return;
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  adjustScreenWidth(
                    (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 10 : 1),
                  );
                }
              }}
            >
              <div
                style={{
                  width: previewWidth * displayScale,
                  height: previewHeight * displayScale,
                }}
              >
                {view && (
                  <iframe
                    ref={frame}
                    title={t("preview")}
                    tabIndex={-1}
                    sandbox="allow-same-origin"
                    srcDoc={view.html}
                    onLoad={() => void inspectPreview()}
                    style={{
                      width: previewWidth,
                      height: previewHeight,
                      transform: `scale(${displayScale})`,
                      pointerEvents: "none",
                    }}
                  />
                )}
              </div>
            </div>
            <div className="wh-pagination">
              <button
                disabled={!view || view.pageIndex === 0 || busy}
                aria-label={t(singleRowRoll ? "rollRows" : "page") + " −"}
                onClick={() =>
                  setPage(
                    Math.max(
                      0,
                      (view?.pageIndex ?? 0) - (view?.previewStep ?? 1),
                    ),
                  )
                }
              >
                ←
              </button>
              <span>
                {t(singleRowRoll ? "rollRows" : "page")}{" "}
                {(view?.pageIndex ?? 0) + 1}
                {view && view.rowsShown > 1
                  ? `–${view.pageIndex + view.rowsShown}`
                  : ""}{" "}
                / {view?.pageCount ?? 1}
              </span>
              <button
                disabled={
                  !view ||
                  view.pageIndex + view.previewStep >= view.pageCount ||
                  busy
                }
                aria-label={t(singleRowRoll ? "rollRows" : "page") + " +"}
                onClick={() =>
                  setPage((view?.pageIndex ?? 0) + (view?.previewStep ?? 1))
                }
              >
                →
              </button>
            </div>
            {(result.error || metricsError) && (
              <p role="alert" className="wh-error">
                {result.error || metricsError}
              </p>
            )}
            <p className="hm-hint">{t("printNote")}</p>
            {shopify && !desktop && (
              <p className="hm-hint wh-own-design">
                {t("ownDesign")}{" "}
                <a data-testid="own-design" href={ownDesign(project)}>
                  {t("ownDesignLink")} →
                </a>
              </p>
            )}
            <div className="hm-actions wh-output">
              <button
                disabled={disabled}
                onClick={() => print("one")}
                title={t("printOneHelp")}
              >
                {t("printOne")}
              </button>
              <button
                className="hm-primary"
                disabled={disabled}
                onClick={() => print("all")}
                title={t("printAllHelp")}
              >
                {t("printAll")}
              </button>
              <button disabled={disabled} onClick={pdf}>
                {t("pdf")}
              </button>
              {project.printer === "zebra" && (
                <button
                  disabled={disabled}
                  onClick={() =>
                    run(async () => {
                      await save(
                        `${filename}.zpl`,
                        await createZpl(project),
                        "zpl",
                      );
                    })
                  }
                >
                  {t("zpl")}
                </button>
              )}
            </div>
            <div ref={answerHost} />
          </div>
        </aside>
        <div
          className="wh-splitter"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("settingsWidth")}
          aria-controls="warehouse-settings"
          aria-valuemin={MIN_EDITOR_WIDTH}
          aria-valuemax={maxEditorWidth}
          aria-valuenow={displayedEditorWidth}
          aria-valuetext={`${displayedEditorWidth} px`}
          title={t("resizeSettings")}
          hidden={settingsHidden}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = {
              pointer: e.pointerId,
              x: e.clientX,
              width: displayedEditorWidth,
            };
          }}
          onPointerMove={(e) => {
            const start = drag.current;
            if (!start || start.pointer !== e.pointerId) return;
            setEditorWidth(
              clampEditorWidth(
                start.width +
                  (e.clientX - start.x) * (isRTL(language) ? -1 : 1),
              ),
            );
          }}
          onPointerUp={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.releasePointerCapture(e.pointerId);
            drag.current = null;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onDoubleClick={() => setEditorWidth(null)}
          onKeyDown={(e) => {
            if (e.altKey || e.ctrlKey || e.metaKey) return;
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              const direction =
                (e.key === "ArrowRight" ? 1 : -1) * (isRTL(language) ? -1 : 1);
              setEditorWidth(
                clampEditorWidth(
                  displayedEditorWidth + direction * (e.shiftKey ? 10 : 1),
                ),
              );
            } else if (e.key === "Home" || e.key === "End") {
              e.preventDefault();
              setEditorWidth(
                e.key === "Home" ? MIN_EDITOR_WIDTH : maxEditorWidth,
              );
            }
          }}
        >
          <span aria-hidden="true">
            <svg
              width="22"
              height="16"
              viewBox="0 0 22 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M7 4 3 8l4 4M3 8h16m-4-4 4 4-4 4" />
            </svg>
          </span>
        </div>
        <fieldset
          id="warehouse-settings"
          disabled={busy}
          className="wh-editor"
          hidden={settingsHidden}
        >
          <section className="wh-step">
            <h2>02 · {t("paperType")}</h2>
            <div className="wh-panel wh-paper-panel">
              {project.printer === "office" && (
                <div className="hm-tabs wh-sheet-size" data-testid="sheet-size">
                  {(["letter", "a4"] as const).map((size) => (
                    <button
                      key={size}
                      type="button"
                      aria-pressed={sheet === size}
                      onClick={() => {
                        if (sheet === size) return;
                        setCustomPaper(false);
                        patch({
                          paper: { ...presets[size] },
                          stock: size,
                          start: 0,
                          offsetX: 0,
                          offsetY: 0,
                        });
                      }}
                    >
                      {size === "a4"
                        ? "A4 · 210 × 297 mm"
                        : "Letter · 8.5 × 11 in"}
                    </button>
                  ))}
                </div>
              )}
              <label>
                {t("preset")}
                <select
                  data-testid="warehouse-paper"
                  data-fix="paper"
                  value={customPaper ? "custom" : (stock?.key ?? "custom")}
                  onChange={(e) => {
                    setCustomPaper(e.target.value === "custom");
                    if (e.target.value === "custom" && paperSettings.current)
                      paperSettings.current.open = true;
                    if (presets[e.target.value])
                      patch({
                        paper: { ...presets[e.target.value] },
                        stock: e.target.value,
                        start: 0,
                        offsetX: 0,
                        offsetY: 0,
                      });
                  }}
                >
                  <option value="custom">{t("custom")}</option>
                  {paperGroups.map((group) => {
                    const options = stocks
                      .filter((s) => s.group === group)
                      .map((s) => (
                        <option key={s.key} value={s.key}>
                          {stockLabel(s)}
                        </option>
                      ));
                    return paperGroups.length > 1 ? (
                      <optgroup key={group} label={t(`group_${group}`)}>
                        {options}
                      </optgroup>
                    ) : (
                      options
                    );
                  })}
                </select>
              </label>
              {cost && (
                <p className="wh-cost" data-testid="paper-cost">
                  <strong>{t("costTitle")}</strong>{" "}
                  {t("costGenuine")
                    .replace("{name}", stock!.name)
                    .replace("{low}", String(stock!.cents![0]))
                    .replace("{high}", String(stock!.cents![1]))}{" "}
                  {cost === "locked"
                    ? t("costLocked")
                    : cost === "open"
                      ? t("costOpen")
                      : ""}
                  {!desktop && (
                    <>
                      {" "}
                      <a
                        href={`/${language === "zh-Hans" ? "zh-Hans" : "en"}/blog/label-paper-cost-dymo-avery-zebra/`}
                      >
                        {t("costLink")} →
                      </a>
                    </>
                  )}
                </p>
              )}
              <details className="wh-paper-settings" ref={paperSettings}>
                <summary>{t("paperSettings")}</summary>
                <div className="wh-fields">
                  {(
                    [
                      "pageWidth",
                      "pageHeight",
                      "width",
                      "height",
                      "columns",
                      "rows",
                      "left",
                      "right",
                      "top",
                      "bottom",
                      "gapX",
                      "gapY",
                    ] as (keyof Paper | "right" | "bottom")[]
                  ).map((key) =>
                    num(
                      key,
                      t(key as WarehouseKey | HomeKey),
                      key === "right" || key === "bottom"
                        ? margins[key]
                        : (project.paper[key] as number),
                      (n) =>
                        key === "right" || key === "bottom"
                          ? updatePaper(
                              setOppositeMargin(project.paper, key, n),
                            )
                          : updatePaper({ [key]: n }),
                      ["columns", "rows"].includes(key) ? "" : "mm",
                    ),
                  )}
                  {num(
                    "offsetX",
                    t("offsetX"),
                    project.offsetX,
                    (n) => patch({ offsetX: n }),
                    "mm",
                  )}
                  {num(
                    "offsetY",
                    t("offsetY"),
                    project.offsetY,
                    (n) => patch({ offsetY: n }),
                    "mm",
                  )}
                  {num("skip", t("start"), project.start, (n) =>
                    patch({ start: n }),
                  )}
                  <label>
                    {t("dpi")}
                    <select
                      aria-label={t("dpi")}
                      value={project.dpi}
                      onChange={(e) => patch({ dpi: Number(e.target.value) })}
                    >
                      {[203, 300, 600].map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <p className="hm-hint">{t("marginHelp")}</p>
              </details>
              <p className="hm-hint">
                {t(project.paper.medium === "roll" ? "rollNote" : "layoutNote")}
              </p>
              <section
                className="wh-symbol-size"
                data-testid="warehouse-symbol-size"
                aria-labelledby="wh-barcode-heading"
              >
                <h3 id="wh-barcode-heading">{t("barcodeSection")}</h3>
                <div className="wh-fields">
                  <label>
                    {t("format")}
                    <select
                      aria-label={t("format")}
                      value={project.format}
                      onChange={(e) =>
                        patch({
                          format: e.target.value as WarehouseProject["format"],
                        })
                      }
                    >
                      <option value="auto">{t("auto")}</option>
                      <option value="code128">Code 128</option>
                      <option value="qrcode">QR</option>
                      {retail && (
                        <>
                          <option value="ean13">EAN-13</option>
                          <option value="upca">UPC-A</option>
                          <option value="ean8">EAN-8</option>
                          <option value="none">{t("none")}</option>
                        </>
                      )}
                    </select>
                  </label>
                  <label>
                    {t("symbolSize")}
                    <select
                      aria-label={t("symbolSize")}
                      disabled={project.format === "none"}
                      value={project.symbolSize ? "custom" : "auto"}
                      onChange={(e) =>
                        patch({
                          symbolSize:
                            e.target.value === "auto"
                              ? null
                              : {
                                  moduleDots:
                                    firstSymbol?.moduleDots ??
                                    (project.format === "qrcode" ? 4 : 3),
                                  height:
                                    Math.ceil(
                                      (firstSymbol?.heightMm ??
                                        Math.max(4, project.paper.height / 2)) *
                                        1000,
                                    ) / 1000,
                                },
                        })
                      }
                    >
                      <option value="auto">{t("symbolAuto")}</option>
                      <option value="custom">{t("symbolCustom")}</option>
                    </select>
                  </label>
                </div>
                {project.symbolSize && project.format !== "none" && (
                  <>
                    <div className="wh-fields">
                      {num(
                        "moduleDots",
                        t("symbolModule"),
                        project.symbolSize.moduleDots ??
                          firstSymbol?.moduleDots ??
                          3,
                        (moduleDots) =>
                          patch({
                            symbolSize: {
                              height: project.symbolSize!.height,
                              moduleDots,
                            },
                          }),
                        "dots",
                      )}
                      {project.format !== "qrcode" &&
                        num(
                          "symbolHeight",
                          t("symbolHeight"),
                          project.symbolSize.height,
                          (height) =>
                            patch({
                              symbolSize: {
                                moduleDots:
                                  project.symbolSize!.moduleDots ??
                                  firstSymbol?.moduleDots ??
                                  3,
                                height,
                              },
                            }),
                          "mm",
                        )}
                    </div>
                    <p className="hm-hint">{t("symbolSizeHelp")}</p>
                  </>
                )}
                {retail && <p className="hm-hint">{t("codeHelp")}</p>}
                <div
                  className="wh-code-preview"
                  data-testid="warehouse-code-preview"
                >
                  <h4>{t("symbolPreview")}</h4>
                  {result.error || metricsError ? (
                    <p className="wh-error" role="alert">
                      {result.error || metricsError}
                    </p>
                  ) : project.format === "none" ? (
                    <p className="hm-hint">{t("noCode")}</p>
                  ) : firstSymbol ? (
                    <>
                      <div className="wh-code-image">
                        <img
                          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(firstSymbol.codeSvg)}`}
                          alt={t("symbolPreview")}
                          style={{ width: `${firstSymbol.widthMm}mm` }}
                          data-width-mm={firstSymbol.widthMm}
                          data-height-mm={firstSymbol.heightMm}
                        />
                      </div>
                      <p
                        className="hm-hint"
                        data-testid="warehouse-symbol-actual"
                      >
                        {t("symbolActual")} ·{" "}
                        {{
                          qrcode: "QR",
                          code128: "Code 128",
                          ean13: "EAN-13",
                          ean8: "EAN-8",
                          upca: "UPC-A",
                        }[firstSymbol.format] || firstSymbol.format}{" "}
                        · {firstSymbol.widthMm.toFixed(2)} ×{" "}
                        {firstSymbol.heightMm.toFixed(2)} mm
                        {" · "}
                        {firstSymbol.moduleDots} {t("symbolDots")}
                      </p>
                    </>
                  ) : (
                    <p className="hm-hint">{t("empty")}</p>
                  )}
                </div>
              </section>
            </div>
          </section>

          {retail ? (
            <RetailEditor
              project={project}
              shopify={shopify}
              language={language}
              onChange={change}
              onNotice={setNotice}
              incoming={incomingRetail}
              onPickFile={() => csvFile.current?.click()}
              onSample={() =>
                void run(() =>
                  shopify
                    ? save("Shopify-products-sample.csv", shopifySample, "csv")
                    : save(
                        "BarcodeMate-retail-sample.csv",
                        retailSample,
                        "csv",
                      ),
                )
              }
            />
          ) : (
            <section className="wh-step">
              <h2>03 · {t("label")}</h2>
              <div className="wh-panel wh-label-panel">
                {project.mode === "shelf" && (
                  <RackDiagram language={language} />
                )}
                <div className="hm-tabs">
                  {(["shelf", "sku"] as const).map((mode) => (
                    <button
                      key={mode}
                      data-mode={mode}
                      aria-pressed={project.mode === mode}
                      onClick={() => patch({ mode })}
                    >
                      {t(mode)}
                    </button>
                  ))}
                </div>
                {project.mode === "shelf" && (
                  <>
                    <div className="wh-fields wh-sequence-fields">
                      <label>
                        {t("zone")}
                        <input
                          value={sequence.zone}
                          maxLength={20}
                          onChange={(e) =>
                            setSequence({ ...sequence, zone: e.target.value })
                          }
                        />
                      </label>
                      {(["start", "racks", "levels", "bins"] as const).map(
                        (key) =>
                          num(
                            key,
                            t(key === "start" ? "firstRack" : key),
                            sequence[key],
                            (n) => setSequence({ ...sequence, [key]: n }),
                          ),
                      )}
                    </div>
                    <button
                      onClick={() => {
                        try {
                          updateItems(
                            shelfItems(
                              sequence.zone,
                              sequence.start,
                              sequence.racks,
                              sequence.levels,
                              sequence.bins,
                            ),
                          );
                        } catch (e) {
                          setNotice(fail(e));
                        }
                      }}
                    >
                      {t("generate")}
                    </button>
                  </>
                )}
                <details
                  className="wh-import"
                  open={table.length ? true : undefined}
                >
                  <summary>{t("import")}</summary>
                  <div className="hm-actions">
                    <button onClick={() => csvFile.current?.click()}>
                      {t("import")}
                    </button>
                    <button
                      onClick={() =>
                        run(() =>
                          save(
                            "BarcodeMate-warehouse-sample.csv",
                            sample,
                            "csv",
                          ),
                        )
                      }
                    >
                      {t("sample")}
                    </button>
                  </div>
                  <label>
                    {t("paste")}
                    <textarea
                      value={csv}
                      onChange={(e) => {
                        setCsv(e.target.value);
                        setTable([]);
                      }}
                      placeholder={sample}
                      rows={4}
                    />
                  </label>
                  <button onClick={() => stage(csv)}>{t("preview")}</button>
                  {table.length > 0 && (
                    <>
                      <label className="hm-check">
                        <input
                          type="checkbox"
                          checked={header}
                          onChange={(e) => setHeader(e.target.checked)}
                        />
                        {t("header")}
                      </label>
                      <div className="wh-fields">
                        {(["code", "name", "location", "copies"] as const).map(
                          (key) => (
                            <label key={key}>
                              {t(key === "copies" ? "quantity" : key)}
                              <select
                                data-map={key}
                                value={map[key]}
                                onChange={(e) =>
                                  setMap({
                                    ...map,
                                    [key]: Number(e.target.value),
                                  })
                                }
                              >
                                {key !== "code" && (
                                  <option value={-1}>{t("skip")}</option>
                                )}
                                {table[0].map((cell, i) => (
                                  <option key={i} value={i}>
                                    {t("column")} {i + 1}
                                    {header ? ` · ${cell}` : ""}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ),
                        )}
                      </div>
                      <div className="wh-table-scroll">
                        <table>
                          <tbody>
                            {table.slice(0, 4).map((cells, i) => (
                              <tr key={i}>
                                {cells.map((cell, j) => (
                                  <td key={j}>{cell}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <button
                        className="hm-primary"
                        onClick={() => {
                          try {
                            const items = importItems(table, map, header);
                            const next = validateProject({
                              ...project,
                              lists: {
                                ...project.lists,
                                [project.mode]: items,
                              },
                            });
                            change(next);
                            setTable([]);
                            setCsv("");
                            setListPage(0);
                          } catch (e) {
                            setNotice(fail(e));
                          }
                        }}
                      >
                        {t("apply")}
                      </button>
                    </>
                  )}
                </details>
                <div className="wh-table-scroll">
                  <table className="wh-items">
                    <thead>
                      <tr>
                        {(
                          [
                            "code",
                            "name",
                            "location",
                            "quantity",
                            "remove",
                          ] as const
                        ).map((k) => (
                          <th key={k}>{t(k)}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows
                        .slice(listPage * 20, listPage * 20 + 20)
                        .map((item, index) => (
                          <tr key={item.id}>
                            {(["code", "name", "location"] as const).map(
                              (k) => (
                                <td key={k}>
                                  <input
                                    aria-label={`${t(k)} ${listPage * 20 + index + 1}`}
                                    value={item[k]}
                                    maxLength={
                                      k === "code"
                                        ? 160
                                        : k === "name"
                                          ? 120
                                          : 80
                                    }
                                    onChange={(e) =>
                                      updateItems(
                                        rows.map((r) =>
                                          r.id === item.id
                                            ? { ...r, [k]: e.target.value }
                                            : r,
                                        ),
                                      )
                                    }
                                  />
                                </td>
                              ),
                            )}
                            <td>
                              <label className="wh-quantity">
                                <span className="wh-sr">
                                  {t("quantity") +
                                    " " +
                                    (listPage * 20 + index + 1)}
                                </span>
                                <AdjustmentInput
                                  integer
                                  value={item.copies}
                                  onChange={(n) =>
                                    updateItems(
                                      rows.map((r) =>
                                        r.id === item.id
                                          ? { ...r, copies: n }
                                          : r,
                                      ),
                                    )
                                  }
                                />
                              </label>
                            </td>
                            <td>
                              <button
                                aria-label={t("remove") + " " + item.code}
                                onClick={() => {
                                  updateItems(
                                    rows.filter((r) => r.id !== item.id),
                                  );
                                  setListPage(
                                    Math.min(
                                      listPage,
                                      Math.max(
                                        0,
                                        Math.ceil((rows.length - 1) / 20) - 1,
                                      ),
                                    ),
                                  );
                                }}
                              >
                                ×
                              </button>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
                <div className="hm-actions">
                  <button
                    disabled={rows.length >= 1000}
                    onClick={() => {
                      updateItems([
                        ...rows,
                        {
                          id: crypto.randomUUID(),
                          code: `SKU-${String(rows.length + 1).padStart(3, "0")}`,
                          name: "",
                          location: "",
                          copies: 1,
                        },
                      ]);
                      setListPage(Math.floor(rows.length / 20));
                    }}
                  >
                    {t("addRow")}
                  </button>
                  {rows.length > 20 && (
                    <>
                      <button
                        disabled={listPage === 0}
                        onClick={() => setListPage(listPage - 1)}
                      >
                        ←
                      </button>
                      <span>
                        {listPage + 1} / {Math.ceil(rows.length / 20)}
                      </span>
                      <button
                        disabled={(listPage + 1) * 20 >= rows.length}
                        onClick={() => setListPage(listPage + 1)}
                      >
                        →
                      </button>
                    </>
                  )}
                </div>
              </div>
            </section>
          )}
        </fieldset>
      </div>
    </section>
  );
}
