import React, { useEffect, useMemo, useRef, useState } from "react";
import { parseTable } from "../core/batch";
import { catalog } from "../core/model";
import {
  DASH, DPIS, DesignError, labelOnPaper, LIMITS, dotsPerMm, fitBarcode, freeSpot, leastModule, fill, labelCount, labelDocument, monochrome, toneOf, CUT, TONES, move, newElement, newId, newLabel, printDpi, renderLabel, resize, resizeSquare, restack, snapLines, squareCode, standardQuiet, tableFrom, validateLabel,
  type BarcodeElement, type Dpi, type Element, type ImageElement, type Handle, type Issue, type Kind, type Label, type Rotation, type ShapeElement, type Stack, type TextElement,
} from "./core";
import { designText, type DesignKey } from "./i18n";
import { inkPictures } from "./pictures";
import { PrinterPanel } from "./PrinterPanel";
import { labelDots, zplJobs } from "./zpl";
import { nativeLabelZpl } from "./nativeZpl";

const STORE = "barcodemate.design.v1";
/** Set once someone has read why barcodes resize in steps and asked not to be told again. */
const STEP_NOTE = "barcodemate.design.stepNote";
/** Marks clipboard text as one of this editor's elements. */
const CLIP = "barcodemate-design-element";
const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
// 102 by 152 is the 4 by 6 inch shipping label, which is sold under both that name and 100 by 150.
const SIZES: [number, number][] = [[40, 30], [50, 30], [60, 40], [70, 50], [100, 50], [100, 100], [100, 150], [102, 152]];
const COMMON = ["code128", "qrcode", "ean13", "upca", "datamatrix", "code39", "ean8", "itf14", "gs1-128", "pdf417"];

// Layouts kept by name, beside the one being worked on. `current` is the kept layout the work came from.
const LIBRARY = "barcodemate.design.library.v1";
const LIBRARY_MOST = 50;
/** A kept layout; when and for which label stock it was saved, where known, lets other tools offer the latest fitting one. */
interface Kept { id: string; name: string; label: Label; saved?: number; stock?: string }
interface Library { current: string | null; items: Kept[] }
function loadLibrary(): Library {
  try {
    const value = JSON.parse(localStorage.getItem(LIBRARY) || "null");
    if (value && Array.isArray(value.items)) {
      const items: Kept[] = [];
      for (const item of value.items.slice(0, LIBRARY_MOST)) {
        try {
          if (typeof item.id === "string" && typeof item.name === "string") items.push({
            id: item.id, name: item.name.slice(0, 120), label: validateLabel(item.label),
            ...(Number.isFinite(item.saved) ? { saved: item.saved } : {}),
            ...(typeof item.stock === "string" ? { stock: item.stock.slice(0, 80) } : {}),
          });
        } catch { /* One unreadable layout does not take the others with it. */ }
      }
      return { current: items.some((item) => item.id === value.current) ? value.current : null, items };
    }
  } catch { /* Nothing kept yet, or storage is closed. */ }
  return { current: null, items: [] };
}
const same = (a: Label, b: Label) => {
  try { return JSON.stringify(validateLabel(a)) === JSON.stringify(validateLabel(b)); } catch { return false; }
};

const HANDED = "\u0000paper";
function load(): Label {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved) return validateLabel(JSON.parse(saved));
  } catch {
    // Anything unreadable is left in storage untouched until the next change replaces it.
  }
  return newLabel();
}
const download = (name: string, blob: Blob) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
const fileName = (label: Label) => (label.name.trim().replace(/[\\/:*?"<>|]+/g, "-") || "label").slice(0, 60);

/** A picture small enough to keep in the layout: at most 1000 pixels on its long side. */
async function readPicture(file: File): Promise<{ src: string; ratio: number }> {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new DesignError("imageType");
  const bitmap = await createImageBitmap(file).catch(() => { throw new DesignError("imageType"); });
  const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  // Photographs keep to JPEG; anything that may be transparent stays PNG.
  let src = canvas.toDataURL(file.type === "image/jpeg" ? "image/jpeg" : "image/png", 0.9);
  if (src.length > LIMITS.image) src = canvas.toDataURL("image/jpeg", 0.8);
  if (src.length > LIMITS.image) throw new DesignError("imageTooLarge");
  return { src, ratio: canvas.width / canvas.height };
}

export function Designer({ language, initialLabel, initialRow = 0, initialKept, stock, onApply, lockPaperSize = false, lockResolution = false }: { language: string; initialLabel?: Label; initialRow?: number; initialKept?: string; stock?: string; onApply?: (label: Label) => void; lockPaperSize?: boolean; lockResolution?: boolean }) {
  const t = (key: DesignKey, detail = "", limit = "") => designText(language, key, detail, limit);
  const [label, setLabel] = useState<Label>(() => initialLabel ?? load());
  const [selected, setSelected] = useState<string | null>(null);
  const [row, setRow] = useState(initialRow);
  const [notice, setNotice] = useState("");
  const [stored, setStored] = useState(false);
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const [table, setTable] = useState("");
  const [room, setRoom] = useState(600);
  const [history, setHistory] = useState({ undo: 0, redo: 0 });
  // Whether the size is being typed by hand. It starts so when the label is not one of the listed
  // sizes, and stays so while typing even if the numbers pass through a listed one.
  const [customSize, setCustomSize] = useState(() => !SIZES.some(([w, h]) => w === label.width && h === label.height));
  const customWidth = useRef<HTMLInputElement>(null);
  const [stepNote, setStepNote] = useState(false);
  /** Which kind of code the note is about: the one last resized. Bars and squares are explained in their own words. */
  const [noteMatrix, setNoteMatrix] = useState(false);
  const [narrow, setNarrow] = useState(() => matchMedia("(max-width: 900px)").matches);
  useEffect(() => {
    const query = matchMedia("(max-width: 900px)");
    const listen = () => setNarrow(query.matches);
    query.addEventListener("change", listen);
    return () => query.removeEventListener("change", listen);
  }, []);
  const noteWanted = useRef(true);
  /** Resizing a barcode does not look like resizing anything else; say why when it happens. */
  const explainSteps = (type: string) => {
    setNoteMatrix(leastModule(type).code === "fineModule");
    if (!noteWanted.current) return;
    try {
      if (localStorage.getItem(STEP_NOTE) === "off") {
        noteWanted.current = false;
        return;
      }
    } catch {
      // Without storage it is simply shown again next visit.
    }
    setStepNote(true);
  };
  const undo = useRef<Label[]>([]), redo = useRef<Label[]>([]);
  const stage = useRef<HTMLDivElement>(null), backup = useRef<HTMLInputElement>(null), picture = useRef<HTMLInputElement>(null);
  const replacing = useRef<string | null>(null);
  const drag = useRef<{ id: string; handle: Handle | null; x: number; y: number; box: Element; lines: { x: number[]; y: number[] }; moved: boolean } | null>(null);

  const remember = () => {
    undo.current = [...undo.current.slice(-49), label];
    redo.current = [];
    setHistory({ undo: undo.current.length, redo: 0 });
  };
  const change = (next: Label) => {
    remember();
    setLabel({ ...next, ...(lockPaperSize && initialLabel ? { width: initialLabel.width, height: initialLabel.height } : {}), ...(lockResolution && initialLabel ? { dpi: initialLabel.dpi } : {}) });
    setNotice("");
  };
  const step = (from: React.RefObject<Label[]>, to: React.RefObject<Label[]>) => {
    const previous = from.current.pop();
    if (!previous) return;
    to.current.push(label);
    setLabel(previous);
    setHistory({ undo: undo.current.length, redo: redo.current.length });
    if (selected && !previous.elements.some((element) => element.id === selected)) setSelected(null);
  };
  const explain = (error: unknown) =>
    setNotice(error instanceof DesignError ? t(error.code) : error instanceof Error ? error.message : String(error));

  // Handed a label, the designer shows it; it is a kept layout only when the tool says which one it came from.
  const [library, setLibrary] = useState<Library>(() => {
    const value = loadLibrary();
    return initialLabel ? { ...value, current: initialKept && value.items.some((item) => item.id === initialKept) ? initialKept : null } : value;
  });
  const [ask, setAsk] = useState<{ kind: "switch"; to: string } | { kind: "delete" } | { kind: "name"; copy: boolean; then?: string; apply?: boolean } | null>(null);
  const [naming, setNaming] = useState("");
  /** A new entry in the list is named by the person saving it, not by whatever the label happened to be called. */
  const askName = (copy: boolean, then?: string, apply = false) => {
    setNaming(label.name);
    setAsk({ kind: "name", copy, then, apply });
  };
  /** Nothing changed: the template goes back as it is, under the name it already has, without saving anything. */
  const applyUnchanged = () => {
    try { onApply?.(validateLabel({ ...label, name: kept?.name ?? label.name, rows: [] })); } catch (error) { explain(error); }
  };
  /** Save under the chosen name, then hand the saved template back to the tool that opened the designer. */
  const applyAs = (name: string) => {
    try {
      // Under its own name it updates the template it came from; under a new name it is a new template.
      const next = keep(!!kept && name.trim() !== kept.name, name);
      if (!next) return false;
      onApply?.(validateLabel({ ...label, name: next.items.find((item) => item.id === next.current)!.name, rows: [] }));
      return true;
    } catch (error) {
      explain(error);
      return false;
    }
  };
  const kept = library.items.find((item) => item.id === library.current);
  // Opened from the batch tool, the rows are the batch's own data and the name is asked for on saving:
  // only the design itself counts as a change, measured against the chosen template, or else against
  // the label as it was handed over.
  const design = (value: Label): Label => (onApply ? { ...value, name: "", columns: [], rows: [] } : value);
  const modified = useMemo(() => {
    const base = kept?.label ?? (onApply ? initialLabel : undefined);
    return !base || !same(design(label), design(base));
  }, [label, kept]);
  const storeLibrary = (next: Library) => {
    try {
      localStorage.setItem(LIBRARY, JSON.stringify(next));
    } catch {
      setNotice(t("storageFull"));
      return false;
    }
    setLibrary(next);
    return true;
  };
  /** A name no other kept layout has, so the list never shows two alike. */
  const freeName = (wanted: string, except?: string) => {
    const base = wanted.trim() || t("untitled");
    const taken = new Set(library.items.filter((item) => item.id !== except).map((item) => item.name));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
  };
  const keep = (copy: boolean, wanted = label.name) => {
    const id = !copy && kept ? kept.id : newId(library.items.map((item) => item.id));
    if ((!kept || copy) && library.items.length >= LIBRARY_MOST) {
      setNotice(t("libraryFull"));
      return null;
    }
    const name = freeName(wanted, id);
    const saved = validateLabel({ ...label, name, ...(onApply ? { rows: [] } : {}) });
    const stamp = { saved: Date.now(), ...(stock ? { stock } : {}) };
    const items = library.items.some((item) => item.id === id)
      ? library.items.map((item) => (item.id === id ? { ...item, id, name, label: saved, ...stamp } : item))
      : [...library.items, { id, name, label: saved, ...stamp }];
    const next = { current: id, items };
    if (!storeLibrary(next)) return null;
    if (name !== label.name) setLabel({ ...label, name });
    setNotice(`${t("keptAs")} ${name}`);
    return next;
  };
  /** The label another tool asked for by its paper, waiting for a decision about unsaved work. */
  const handed = useRef<Label | null>(null);
  const openHanded = (next: Label, from: Library = library) => {
    undo.current = [];
    redo.current = [];
    setHistory({ undo: 0, redo: 0 });
    setLabel(next);
    setSelected(null);
    setRow(0);
    setNotice("");
    setAsk(null);
    setCustomSize(!SIZES.some(([w, h]) => w === next.width && h === next.height));
    if (from.current) storeLibrary({ ...from, current: null });
    handed.current = null;
  };
  // A link such as ?paper=54x25.4&dpi=300&stock=Dymo%2030336 starts a label on that paper.
  useEffect(() => {
    let next: Label;
    try {
      const query = new URLSearchParams(location.search);
      const size = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(query.get("paper") || "");
      if (!size) return;
      next = labelOnPaper(Number(size[1]), Number(size[2]), Number(query.get("dpi")) || 300, query.get("stock") || "");
      window.history.replaceState(null, "", location.pathname);
    } catch {
      return;
    }
    // Coming back through the same link does not throw away what was begun on it.
    if (label.width === next.width && label.height === next.height && label.name.startsWith(next.name.trim())) return;
    if ((kept && !modified) || same(label, newLabel())) return openHanded(next);
    handed.current = next;
    setAsk({ kind: "switch", to: HANDED });
  }, []);
  const openKept = (id: string, from: Library = library) => {
    if (id === HANDED) {
      if (handed.current) openHanded(handed.current, from);
      return;
    }
    const item = from.items.find((entry) => entry.id === id);
    if (!item) return;
    // Another layout is another piece of work: its undo steps do not belong to this one.
    undo.current = [];
    redo.current = [];
    setHistory({ undo: 0, redo: 0 });
    setLabel(initialLabel ? { ...item.label, columns: initialLabel.columns, rows: initialLabel.rows, ...(lockPaperSize ? { width: initialLabel.width, height: initialLabel.height } : {}), ...(lockResolution ? { dpi: initialLabel.dpi } : {}) } : item.label);
    setSelected(null);
    // The batch's data stays as it is, and so does the record being looked at.
    if (!initialLabel) setRow(0);
    setNotice("");
    setAsk(null);
    setCustomSize(!SIZES.some(([w, h]) => w === item.label.width && h === item.label.height));
    storeLibrary({ ...from, current: id });
  };
  const choose = (id: string) => {
    if (!id || id === library.current) return;
    // A fresh page with nothing worth keeping, or a kept layout left untouched, can simply be left.
    if (modified && (kept || label.elements.length)) setAsk({ kind: "switch", to: id });
    else openKept(id);
  };
  const detach = () => { if (library.current) storeLibrary({ ...library, current: null }); setAsk(null); };

  useEffect(() => {
    if (onApply) return;
    try {
      localStorage.setItem(STORE, JSON.stringify(label));
      setStored(true);
    } catch {
      setStored(false);
      setNotice(designText(language, "storageFull"));
    }
  }, [label, language]);
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const measure = () => setRoom(node.clientWidth);
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(node);
    return () => watcher.disconnect();
  }, []);

  const shown = Math.min(row, labelCount(label) - 1);
  const [inked, setInked] = useState<Record<string, string>>({});
  /** A request to send just one row to the printer; the printer panel asks for confirmation. */
  const [single, setSingle] = useState<{ row: number; ask: number } | null>(null);
  useEffect(() => {
    let live = true;
    void inkPictures(label).then((next) => { if (live) setInked(next); });
    return () => { live = false; };
  }, [label]);
  const view = useMemo(() => renderLabel(label, shown, inked), [label, shown, inked]);
  /** Screen pixels per millimetre: as large as the stage allows, within reason. */
  const scale = Math.max(1.5, Math.min((room - (room < 420 ? 28 : 48)) / label.width, 460 / label.height, 14));
  const current = label.elements.find((element) => element.id === selected) ?? null;
  const issueFor = (id: string) => view.issues.find((issue) => issue.id === id);
  const describe = (element: Element, index: number) => {
    const content = element.kind === "barcode" ? element.data : element.kind === "text" ? element.text.split("\n")[0] : "";
    // A QR code is a barcode to the program and a different thing to everyone else.
    const kind = element.kind === "barcode" && catalog.find((type) => type.id === element.type)?.twoDimensional ? "matrix" : element.kind === "line" && element.dash ? "dashed" : element.kind;
    return `${t(kind)} ${index + 1}${content ? `: ${content.slice(0, 40)}` : ""}`;
  };
  const message = (issue: Issue) => t(issue.code, issue.detail, issue.limit);

  const update = (id: string, part: Partial<Element>, record = true) => {
    const next = { ...label, elements: label.elements.map((element) => (element.id === id ? ({ ...element, ...part } as Element) : element)) };
    if (record) change(next);
    else setLabel(next);
  };
  const add = (kind: Kind | "qr" | "dashed", image?: { src: string; ratio: number }, format?: string) => {
    if (label.elements.length >= LIMITS.elements) return explain(new DesignError("tooManyElements"));
    let element = newElement(label, kind === "qr" ? "barcode" : kind === "dashed" ? "line" : kind, image?.src);
    // The usual tear-off or cut line: dashes of two millimetres, a little apart.
    if (kind === "dashed") element = { ...(element as ShapeElement), dash: { length: 2, gap: 1.5, round: false } };
    if (kind === "qr") {
      // Square, and large enough on any label to scan from a phone; an oblong 2D code (PDF417 and the like) gets the room of a barcode.
      const type = catalog.find((entry) => entry.id === (format ?? "qrcode"))!;
      const side = Math.round(Math.min(label.width, label.height) * 0.45);
      const data = type.id === "qrcode" ? "https://barcodemate.com/" : type.sample;
      element = squareCode(type.id)
        ? { ...(element as BarcodeElement), type: type.id, data, showText: false, w: side, h: side, ...freeSpot(label, side, side) }
        : { ...(element as BarcodeElement), type: type.id, data, showText: false };
    } else if (kind === "barcode" && format) {
      const type = catalog.find((entry) => entry.id === format)!;
      element = { ...(element as BarcodeElement), type: type.id, data: type.sample };
    }
    if (image) {
      const w = Math.min(label.width * 0.4, label.height * 0.6 * image.ratio);
      element = { ...element, w: Math.round(w * 2) / 2, h: Math.round((w / image.ratio) * 2) / 2 };
      Object.assign(element, freeSpot(label, element.w, element.h));
    }
    change({ ...label, elements: [...label.elements, element] });
    setSelected(element.id);
  };
  const remove = (id: string) => {
    change({ ...label, elements: label.elements.filter((element) => element.id !== id) });
    setSelected(null);
  };
  /** Adds a copy of an element, stepped aside far enough to be seen as a second thing and not onto an earlier copy. */
  const duplicate = (element: Element) => {
    if (label.elements.length >= LIMITS.elements) return explain(new DesignError("tooManyElements"));
    let at = { x: element.x + 3, y: element.y + 3 };
    while (label.elements.some((other) => Math.abs(other.x - at.x) < 1.5 && Math.abs(other.y - at.y) < 1.5)) at = { x: at.x + 3, y: at.y + 3 };
    const copy = { ...element, id: newId(label.elements.map((other) => other.id)), ...at };
    change({ ...label, elements: [...label.elements, copy] });
    setSelected(copy.id);
    // The keyboard follows the copy, so that the arrow keys move it and another paste steps on from it.
    setTimeout(() => stage.current?.querySelector<HTMLElement>(`[data-element="${copy.id}"]`)?.focus());
  };

  // Copy, cut and paste. The element travels as text on the system clipboard, so it
  // can be pasted into another tab's layout as well; in a field the keys keep their usual meaning.
  const typing = (target: EventTarget) => /^(INPUT|TEXTAREA|SELECT)$/.test((target as HTMLElement).tagName);
  const copyOut = (event: React.ClipboardEvent, cut: boolean) => {
    if (!current || typing(event.target)) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", JSON.stringify({ [CLIP]: current }));
    if (cut) remove(current.id);
  };
  const pasteIn = async (event: React.ClipboardEvent) => {
    if (typing(event.target)) return;
    const picture = [...event.clipboardData.files].find((file) => file.type.startsWith("image/"));
    const text = event.clipboardData.getData("text/plain");
    let copied: unknown;
    try {
      copied = (JSON.parse(text) as Record<string, unknown>)[CLIP];
    } catch {
      // Not ours.
    }
    if (!copied && !picture) return;
    event.preventDefault();
    try {
      if (copied) {
        // Checked like anything else that comes from outside, by way of a label that holds only it.
        const [element] = validateLabel({ ...newLabel(), elements: [{ ...(copied as object), id: "pasted" }] }).elements;
        duplicate(element);
      } else add("image", await readPicture(picture!));
    } catch (error) {
      explain(error instanceof DesignError ? error : new DesignError("invalid"));
    }
  };
  const stack = (id: string, to: Stack) => {
    const next = restack(label, id, to);
    if (next !== label) change(next);
  };

  const begin = (event: React.PointerEvent, element: Element, handle: Handle | null) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    setSelected(element.id);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    drag.current = { id: element.id, handle, x: event.clientX, y: event.clientY, box: element, lines: snapLines(label, element.id), moved: false };
  };
  const during = (event: React.PointerEvent) => {
    const active = drag.current;
    if (!active) return;
    const dx = (event.clientX - active.x) / scale, dy = (event.clientY - active.y) / scale;
    // A click that wobbles by a pixel or two is a selection, not a move.
    if (!active.moved && Math.hypot(event.clientX - active.x, event.clientY - active.y) < 3) return;
    if (!active.moved) {
      active.moved = true;
      remember();
      if (active.handle && active.box.kind === "barcode") explainSteps(active.box.type);
    }
    const lines = event.altKey ? null : active.lines, reach = 6 / scale;
    const square = active.box.kind === "barcode" && squareCode(active.box.type);
    const next = active.handle ? (square ? resizeSquare : resize)(active.box, active.handle, dx, dy, lines, reach) : move(active.box, dx, dy, lines, reach);
    setGuides(next.guides);
    update(active.id, { x: next.x, y: next.y, w: next.w, h: next.h }, false);
  };
  const end = () => {
    drag.current = null;
    setGuides({});
  };
  const keys = (event: React.KeyboardEvent, element: Element) => {
    const distance = event.altKey ? 0.1 : event.shiftKey ? 5 : 0.5;
    const by: Record<string, [number, number]> = { ArrowLeft: [-distance, 0], ArrowRight: [distance, 0], ArrowUp: [0, -distance], ArrowDown: [0, distance] };
    if (by[event.key]) {
      event.preventDefault();
      update(element.id, { x: Math.round((element.x + by[event.key][0]) * 10) / 10, y: Math.round((element.y + by[event.key][1]) * 10) / 10 });
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      remove(element.id);
    } else if (event.key === "Escape") setSelected(null);
    else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d") {
      event.preventDefault();
      duplicate(element);
    }
  };
  const shortcuts = (event: React.KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return;
    // Inside a field the browser's own undo of the typing comes first.
    if (/^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName)) return;
    event.preventDefault();
    if (event.shiftKey) step(redo, undo);
    else step(undo, redo);
  };

  const number = (value: number, onChange: (next: number) => void, low: number, high: number, stepBy = 0.5) => (
    <input type="number" inputMode="decimal" value={value} min={low} max={high} step={stepBy}
      onChange={(event) => {
        const next = Number(event.target.value);
        if (event.target.value !== "" && Number.isFinite(next) && next >= low && next <= high) onChange(next);
      }} />
  );
  const insertColumn = (column: string) => {
    if (!current) return;
    if (current.kind === "text") update(current.id, { text: `${current.text}\${${column}}` });
    else if (current.kind === "barcode") update(current.id, { data: `\${${column}}` });
  };

  const svgFile = () => download(`${fileName(label)}.svg`, new Blob([view.svg], { type: "image/svg+xml" }));
  /** The label as the print head would lay it down: one pixel per dot, on white. */
  const rasterize = async (svg: string) => {
    const [width, height] = labelDots(label.width, label.height, label.dpi);
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    try {
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(Error("image"));
        image.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, width, height);
      context.imageSmoothingEnabled = false;
      // Drawn at the label's exact size in dots, not the canvas's rounded one, so that a dot stays a dot.
      context.drawImage(image, 0, 0, label.width * dotsPerMm(label.dpi), label.height * dotsPerMm(label.dpi));
      return canvas;
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  const pngFile = async () => {
    try {
      // Asked for afresh, in case a picture was changed a moment ago and its dots are not in the preview yet.
      const canvas = await rasterize(renderLabel(label, shown, await inkPictures(label)).svg);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (blob) download(`${fileName(label)}.png`, blob);
    } catch (error) {
      explain(error);
    }
  };
  /** Every label of the job as ZPL, gathered into requests; refuses if any barcode could not be drawn. */
  /** The print jobs for every label, or for one row only. */
  const zpl = async (only?: number) => {
    const notice = (text: string) => Object.assign(Error(text), { name: "DesignNotice" });
    const labels: string[] = [];
    const pictures = await inkPictures(label);
    for (let index = only ?? 0; index < (only === undefined ? labelCount(label) : only + 1); index++) {
      const drawn = renderLabel(label, index, pictures);
      if (drawn.issues.some((issue) => issue.code === "tooSmall" || issue.code === "encode")) throw notice(t("sendBlocked", String(index + 1)));
      // As the warehouse page sends it: barcodes as the printer's own fields, the rest as small graphics.
      labels.push(await nativeLabelZpl(label, index, pictures, async (svg) => {
        const canvas = await rasterize(svg);
        return canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      }));
    }
    try {
      return zplJobs(labels);
    } catch {
      throw notice(t("sendTooLarge"));
    }
  };
  const print = () => {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.dataset.designPrint = "";
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
    frame.onload = () => {
      frame.contentWindow!.focus();
      frame.contentWindow!.print();
      setTimeout(() => frame.remove(), 60000);
    };
    // Only added once it has its pages: an empty frame would load, and print, a blank sheet.
    void inkPictures(label).then((pictures) => {
      frame.srcdoc = labelDocument(label, pictures);
      document.body.append(frame);
    });
  };

  const size = SIZES.findIndex(([w, h]) => w === label.width && h === label.height);
  // An undo or an opened file can bring a size that is not listed without anyone choosing "custom".
  const custom = customSize || size < 0;
  const types = [...COMMON.map((id) => catalog.find((type) => type.id === id)!).filter(Boolean), ...catalog.filter((type) => !COMMON.includes(type.id))];
  const fittedModule = (element: BarcodeElement) => {
    try {
      const turned = element.rotation === 90 || element.rotation === 270;
      const drawn = fitBarcode(element, fill(element.data, label, shown), printDpi(label.dpi), turned ? element.h : element.w, turned ? element.w : element.h);
      return drawn === "tooSmall" ? "—" : `${drawn.module.toFixed(3)} mm = ${Math.round(drawn.module * dotsPerMm(label.dpi))} ${t("dots")} (${label.dpi} dpi)`;
    } catch {
      return "—";
    }
  };

  // Beside the label where there is a second column, straight under it where there is not:
  // near the resizing either way, and never on top of it.
  // While a code is selected the note speaks of that one, so it follows a change of format
  // or of selection; with nothing selected it stays on the kind last resized.
  const aboutMatrix = current?.kind === "barcode" ? leastModule(current.type).code === "fineModule" : noteMatrix;
  const stepNoteBox = stepNote && (
            <div className="ds-step-note" role="dialog" aria-labelledby="ds-step-title" data-testid="design-step-note">
              <h2 id="ds-step-title">{t(aboutMatrix ? "stepTitleMatrix" : "stepTitle")}</h2>
              <p>{t(aboutMatrix ? "stepBodyMatrix" : "stepBody")}</p>
              {current?.kind === "barcode" && <p><strong>{t(aboutMatrix ? "stepNowMatrix" : "stepNow", fittedModule(current))}</strong></p>}
              <div className="hm-row ds-buttons">
                <button className="hm-primary" data-testid="design-step-never" onClick={() => {
                  noteWanted.current = false;
                  try { localStorage.setItem(STEP_NOTE, "off"); } catch { /* Then it is only for this visit. */ }
                  setStepNote(false);
                }}>{t("stepNever")}</button>
                <button data-testid="design-step-close" onClick={() => setStepNote(false)}>{t("stepClose")}</button>
              </div>
            </div>
  );

  // Each kind of element has its own settings panel, in the order that suits
  // it; they share only the small groups below, never one panel full of
  // conditions. A barcode's panel follows its format: a two-dimensional
  // format gets the 2D code panel.
  const round1 = (n: number) => Math.round(n * 10) / 10;
  type Panel = "barcode" | "matrix" | "text" | "image" | "shape";
  const panelOf = (element: Element): Panel =>
    element.kind === "barcode" ? (catalog.find((type) => type.id === element.type)?.twoDimensional ? "matrix" : "barcode")
      : element.kind === "rect" || element.kind === "line" ? "shape" : element.kind;
  const group = (title: DesignKey, testid: string, children: React.ReactNode) => (
    <fieldset className="ds-group" data-testid={testid}>
      <legend>{t(title)}</legend>
      {children}
    </fieldset>
  );
  const resized = (element: Element) => {
    if (element.kind === "barcode") explainSteps(element.type);
  };
  // The barcode's actual drawing: the code itself, and with its blank margin, as it sits in its box.
  const fittedSize = (element: BarcodeElement) => {
    try {
      const turned = element.rotation === 90 || element.rotation === 270;
      const drawn = fitBarcode(element, fill(element.data, label, shown), printDpi(label.dpi), turned ? element.h : element.w, turned ? element.w : element.h);
      if (drawn === "tooSmall") return "—";
      const matrix = catalog.find((type) => type.id === element.type)?.twoDimensional ?? false;
      const margin = (element.quiet ?? standardQuiet(element.type)) * drawn.module;
      const size = (w: number, h: number) => (turned ? [h, w] : [w, h]).map((n) => n.toFixed(2)).join(" × ") + " mm";
      return t("drawnSize", size(drawn.width - 2 * margin, drawn.height - (matrix ? 2 * margin : 0)), size(drawn.width, drawn.height));
    } catch {
      return "—";
    }
  };
  const sizeGroup = (element: Element, extra?: React.ReactNode) => group("groupSize", "design-size-group", <>
    {element.kind === "barcode" && squareCode(element.type) ? (
      <div className="ds-two">
        <label>{t("side")}{number(Math.min(element.w, element.h), (side) => { update(element.id, { w: side, h: side }); resized(element); }, 2, 500)}</label>
      </div>
    ) : <div className="ds-two">
      <label>{t("w")}{number(element.w, (w) => { update(element.id, { w }); resized(element); }, 2, 500)}</label>
      <label>{t("h")}{number(element.h, (h) => { update(element.id, { h }); resized(element); }, 2, 500)}</label>
    </div>}
    {extra}
  </>);
  const positionGroup = (element: Element) => group("groupPosition", "design-position-group", <>
    <div className="ds-two">
      <label>{t("x")}{number(element.x, (x) => update(element.id, { x }), -500, 1000)}</label>
      <label>{t("y")}{number(element.y, (y) => update(element.id, { y }), -500, 1000)}</label>
    </div>
    <label>{t("rotation")}
      <select value={element.rotation} data-testid="design-rotation" onChange={(event) => {
        const rotation = Number(event.target.value) as Rotation;
        // A quarter turn swaps the box's sides about its middle, so the element keeps its own shape.
        const swap = rotation % 180 !== element.rotation % 180;
        update(element.id, swap ? { rotation, w: element.h, h: element.w, x: Math.round((element.x + (element.w - element.h) / 2) * 10) / 10, y: Math.round((element.y + (element.h - element.w) / 2) * 10) / 10 } : { rotation });
      }}>
        {[0, 90, 180, 270].map((angle) => <option key={angle} value={angle}>{angle}°</option>)}
      </select>
    </label>
  </>);
  const quietGroup = (element: BarcodeElement, matrix: boolean) => group("groupQuiet", "design-quiet-group", <>
    {/* The reset sits beside the name and is always there, so nothing appears or moves when the number changes. */}
    <div className="ds-named" data-testid="design-quiet">
      <div className="ds-name-row">
        <label htmlFor="ds-quiet">{t(matrix ? "quietMatrix" : "quiet")}</label>
        <button className="ds-text-button" disabled={element.quiet === undefined} data-testid="design-quiet-reset"
          onClick={() => update(element.id, { quiet: undefined } as Partial<BarcodeElement>)}>{t("quietReset")}</button>
      </div>
      {/* More than the standard margin would only shrink the code inside the same box, which the size already does. */}
      <input id="ds-quiet" type="number" inputMode="numeric" min={0} max={standardQuiet(element.type)} step={1} value={element.quiet ?? standardQuiet(element.type)}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (event.target.value !== "" && Number.isInteger(next) && next >= 0 && next <= standardQuiet(element.type))
            update(element.id, { quiet: next === standardQuiet(element.type) ? undefined : next } as Partial<BarcodeElement>);
        }} />
    </div>
    <p className="hm-hint" data-testid="design-quiet-help">{t(matrix ? "quietHintMatrix" : "quietHint", String(standardQuiet(element.type)))}</p>
    {element.quiet !== undefined && element.quiet < standardQuiet(element.type) && (
      <p className="hm-hint ds-caution" data-testid="design-quiet-low">{t("quietLow", String(standardQuiet(element.type)))}</p>
    )}
  </>);
  const columnChips = () => label.columns.length > 0 && (
    <div className="hm-chips ds-columns" aria-label={t("insert")}>
      <span>{t("insert")}</span>
      {label.columns.map((column) => <button key={column} data-column={column} onClick={() => insertColumn(column)}>{`\${${column}}`}</button>)}
    </div>
  );
  const closing = (element: Element) => <>
    {issueFor(element.id) && <p className="hm-status ds-issue" role="status">{message(issueFor(element.id)!)}</p>}
    <div className="hm-row ds-buttons">
      <button onClick={() => stack(element.id, "front")} disabled={label.elements.at(-1)?.id === element.id} data-testid="design-front">{t("front")}</button>
      <button onClick={() => stack(element.id, "forward")} disabled={label.elements.at(-1)?.id === element.id} data-testid="design-forward">{t("forward")}</button>
      <button onClick={() => stack(element.id, "backward")} disabled={label.elements[0]?.id === element.id} data-testid="design-backward">{t("backward")}</button>
      <button onClick={() => stack(element.id, "back")} disabled={label.elements[0]?.id === element.id} data-testid="design-back">{t("back")}</button>
      <button onClick={() => duplicate(element)} data-testid="design-duplicate">{t("duplicate")}</button>
      <button onClick={() => remove(element.id)} data-testid="design-remove">{t("remove")}</button>
    </div>
  </>;
  const formatAndContent = (element: BarcodeElement) => <>
    <label>{t("format")}
      <select value={element.type} data-testid="design-format" onChange={(event) => {
        const type = catalog.find((entry) => entry.id === event.target.value)!;
        // Content made for one format rarely suits another; start from that format's own example.
        const side = Math.min(element.w, element.h);
        // A square code in an oblong box would only leave blank box beside it: square it about its middle.
        const squared = squareCode(type.id) && element.w !== element.h ? { w: side, h: side, x: round1(element.x + (element.w - side) / 2), y: round1(element.y + (element.h - side) / 2) } : {};
        update(element.id, { type: type.id, data: /\{[^{}]+\}/.test(element.data) ? element.data : type.sample, quiet: undefined, ...squared } as Partial<BarcodeElement>);
      }}>
        {types.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
      </select>
    </label>
    <label>{t("content")}
      <input value={element.data} maxLength={LIMITS.text} data-testid="design-data" onChange={(event) => update(element.id, { data: event.target.value })} />
    </label>
    {columnChips()}
  </>;
  const codeSize = (element: BarcodeElement, matrix: boolean) => sizeGroup(element, <>
    <p className="hm-hint" data-testid="design-box">{t("boxHint", fittedSize(element))}</p>
    <p className="hm-hint" data-testid="design-module">{t(matrix ? "moduleMatrix" : "module")}: {fittedModule(element)}</p>
  </>);

  const barcodePanel = (element: BarcodeElement) => <>
    {formatAndContent(element)}
    <label className="hm-check"><input type="checkbox" checked={element.showText} onChange={(event) => update(element.id, { showText: event.target.checked })} />{t("showText")}</label>
    {codeSize(element, false)}
    {positionGroup(element)}
    {quietGroup(element, false)}
    {closing(element)}
  </>;
  const matrixPanel = (element: BarcodeElement) => {
    // Data Matrix and the like share the 2D panel; only their module wording differs.
    const squares = leastModule(element.type).code === "fineModule";
    return <>
      {formatAndContent(element)}
      {codeSize(element, squares)}
      {positionGroup(element)}
      {quietGroup(element, squares)}
      {closing(element)}
    </>;
  };
  const textPanel = (element: TextElement) => <>
    <label>{t("content")}
      <textarea rows={3} value={element.text} maxLength={LIMITS.text} data-testid="design-text" onChange={(event) => update(element.id, { text: event.target.value })} />
    </label>
    {columnChips()}
    <div className="ds-four">
      <label>{t("fontSize")}{number(element.size, (next) => update(element.id, { size: next } as Partial<TextElement>), 4, 200, 1)}</label>
      <label>{t("align")}
        <select value={element.align} onChange={(event) => update(element.id, { align: event.target.value } as Partial<TextElement>)}>
          <option value="left">{t("left")}</option><option value="center">{t("center")}</option><option value="right">{t("right")}</option>
        </select>
      </label>
      <label>{t("color")}<input type="color" value={element.color} onChange={(event) => update(element.id, { color: event.target.value } as Partial<TextElement>)} /></label>
      <label className="hm-check"><input type="checkbox" checked={element.bold} onChange={(event) => update(element.id, { bold: event.target.checked } as Partial<TextElement>)} />{t("bold")}</label>
    </div>
    {sizeGroup(element)}
    {positionGroup(element)}
    {closing(element)}
  </>;
  const imagePanel = (element: ImageElement) => <>
    <label>{t("tone")}
      <select value={toneOf(element)} data-testid="design-tone" onChange={(event) => update(element.id, { tone: event.target.value as ImageElement["tone"] } as Partial<ImageElement>)}>
        {TONES.map((tone) => <option key={tone} value={tone}>{t(`tone_${tone}` as DesignKey)}</option>)}
      </select>
    </label>
    {toneOf(element) === "threshold" && (
      <label>{t("cut")} <output>{element.cut ?? CUT.usual}</output>
        <input type="range" min={CUT.low} max={CUT.high} value={element.cut ?? CUT.usual} data-testid="design-cut"
          onChange={(event) => update(element.id, { cut: Number(event.target.value) } as Partial<ImageElement>)} />
      </label>
    )}
    <p className="hm-hint">{t(`toneHelp_${toneOf(element)}` as DesignKey)}</p>
    <button onClick={() => { replacing.current = element.id; picture.current?.click(); }}>{t("replace")}</button>
    {sizeGroup(element)}
    {positionGroup(element)}
    {closing(element)}
  </>;
  const shapePanel = (element: ShapeElement) => <>
    <div className="ds-four">
      <label>{t("stroke")}{number(element.stroke, (stroke) => update(element.id, { stroke } as Partial<ShapeElement>), 0.05, 20, 0.1)}</label>
      <label>{t("color")}<input type="color" value={element.color} onChange={(event) => update(element.id, { color: event.target.value } as Partial<ShapeElement>)} /></label>
      <label>{t("lineStyle")}
        <select value={element.dash ? "dashed" : "solid"} data-testid="design-line-style" onChange={(event) =>
          update(element.id, { dash: event.target.value === "dashed" ? { length: 2, gap: 1.5, round: false } : undefined } as Partial<ShapeElement>)}>
          <option value="solid">{t("solid")}</option><option value="dashed">{t("dashed")}</option>
        </select>
      </label>
    </div>
    {element.dash && (
      <div className="ds-four" data-testid="design-dash">
        <label>{t("dashLength")}{number(element.dash.length, (length) => update(element.id, { dash: { ...element.dash!, length } } as Partial<ShapeElement>), DASH.length[0], DASH.length[1], 0.5)}</label>
        <label>{t("dashGap")}{number(element.dash.gap, (gap) => update(element.id, { dash: { ...element.dash!, gap } } as Partial<ShapeElement>), DASH.gap[0], DASH.gap[1], 0.5)}</label>
        <label className="hm-check"><input type="checkbox" checked={element.dash.round} onChange={(event) => update(element.id, { dash: { ...element.dash!, round: event.target.checked } } as Partial<ShapeElement>)} />{t("roundEnds")}</label>
      </div>
    )}
    {sizeGroup(element)}
    {positionGroup(element)}
    {closing(element)}
  </>;
  const settingsPanel = (element: Element) => {
    switch (panelOf(element)) {
      case "barcode": return barcodePanel(element as BarcodeElement);
      case "matrix": return matrixPanel(element as BarcodeElement);
      case "text": return textPanel(element as TextElement);
      case "image": return imagePanel(element as ImageElement);
      case "shape": return shapePanel(element as ShapeElement);
    }
  };

  return (
    <div className="hm-root ds-root" onKeyDown={shortcuts} onCopy={(event) => copyOut(event, false)} onCut={(event) => copyOut(event, true)} onPaste={(event) => void pasteIn(event)}>
      <div className="hm-heading">
        <div>
          <div className="ds-title">
            <h1>{t("title")}</h1>
            <div className="ds-library">
              <select aria-label={t("library")} data-testid="design-library" value={library.current ?? ""} onChange={(event) => choose(event.target.value)}>
                {!kept && <option value="">{library.items.length ? t("notKept") : t("noneKept")}</option>}
                {library.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <button className={modified ? "hm-primary" : ""} disabled={!modified} data-testid="design-keep" onClick={() => (kept ? keep(false) : askName(false))}>{t("keep")}</button>
              {kept && <button data-testid="design-keep-copy" onClick={() => askName(true)}>{t("keepCopy")}</button>}
              {kept && <button data-testid="design-forget" onClick={() => setAsk({ kind: "delete" })}>{t("forget")}</button>}
              {kept && modified && <span className="ds-modified" data-testid="design-modified">{t("modified")}</span>}
            </div>
          </div>
          {ask?.kind === "name" && (
            <form className="ds-ask" data-testid="design-name-ask" onSubmit={(event) => {
              event.preventDefault();
              if (!naming.trim()) return;
              if (ask.apply) {
                if (applyAs(naming)) setAsk(null);
                return;
              }
              const next = keep(ask.copy, naming);
              if (!next) return;
              if (ask.then) openKept(ask.then, next);
              else setAsk(null);
            }}>
              <label className="ds-name-field">
                {t("nameAsk")}
                <input autoFocus value={naming} maxLength={120} data-testid="design-name"
                  onFocus={(event) => {
                    // A name that ends with its paper is waiting for the rest: type after it.
                    if (/ - $/.test(event.target.value)) event.target.setSelectionRange(event.target.value.length, event.target.value.length);
                    else event.target.select();
                  }}
                  onChange={(event) => setNaming(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setAsk(null); }} />
              </label>
              <button type="submit" className="hm-primary" disabled={!naming.trim()} data-testid="design-name-save">{ask.apply ? t("applySave") : t("keep")}</button>
              <button type="button" data-testid="design-name-cancel" onClick={() => setAsk(null)}>{t("cancel")}</button>
            </form>
          )}
          {ask && ask.kind !== "name" && (
            <div className="ds-ask" role="alertdialog" aria-label={t("library")} data-testid="design-ask">
              <span>{ask.kind === "delete" ? `${t("forgetAsk")} ${kept?.name ?? ""}` : t("switchAsk")}</span>
              {ask.kind === "delete" ? (
                <button className="hm-primary" data-testid="design-ask-yes" onClick={() => {
                  storeLibrary({ current: null, items: library.items.filter((item) => item.id !== library.current) });
                  setAsk(null);
                }}>{t("forget")}</button>
              ) : (
                <>
                  <button className="hm-primary" data-testid="design-ask-keep" onClick={() => { if (!kept) return askName(false, ask.to); const next = keep(false); if (next) openKept(ask.to, next); }}>{t("keepThenSwitch")}</button>
                  <button data-testid="design-ask-drop" onClick={() => openKept(ask.to)}>{t("switchAnyway")}</button>
                </>
              )}
              <button data-testid="design-ask-no" onClick={() => setAsk(null)}>{t("cancel")}</button>
            </div>
          )}
          <p>{t("description")}</p>
        </div>
        <div className="hm-actions">
          {/* Applying saves a template, so it is named first; the paper it was made for is already filled in. */}
          {/* Unchanged, the template simply goes back; changed, it is named and kept first. */}
          {onApply && <button className="hm-primary" data-testid="design-apply-batch" data-modified={modified}
            onClick={() => (modified ? askName(false, undefined, true) : applyUnchanged())}>{t(modified ? "applySave" : "applyOnly")}</button>}
          <span className="hm-autosave">{stored ? t("saved") : ""}</span>
          <button disabled={!history.undo} onClick={() => step(undo, redo)} data-testid="design-undo">{t("undo")}</button>
          <button disabled={!history.redo} onClick={() => step(redo, undo)} data-testid="design-redo">{t("redo")}</button>
          <details className="hm-backup">
            <summary>{t("backup")}</summary>
            <div className="hm-backup-options">
              <button onClick={() => download(`${fileName(label)}.json`, new Blob([JSON.stringify(validateLabel(label), null, 2)], { type: "application/json" }))}>{t("saveFile")}</button>
              <button onClick={() => backup.current?.click()}>{t("openFile")}</button>
              <button onClick={() => { change(newLabel()); setSelected(null); setRow(0); detach(); }}>{t("startOver")}</button>
            </div>
          </details>
        </div>
      </div>
      <p className="hm-hint ds-experimental">{t("experimental")}</p>
      <input hidden type="file" ref={backup} accept=".json,application/json" data-testid="design-backup"
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          try {
            change(validateLabel(JSON.parse(await file.text())));
            detach();
            setSelected(null);
            setRow(0);
          } catch (error) {
            explain(error instanceof DesignError ? error : new DesignError("invalid"));
          }
        }} />
      <input hidden type="file" ref={picture} accept="image/png,image/jpeg,image/gif,image/webp" data-testid="design-picture"
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          try {
            const image = await readPicture(file);
            if (replacing.current) update(replacing.current, { src: image.src });
            else add("image", image);
          } catch (error) {
            explain(error);
          } finally {
            replacing.current = null;
          }
        }} />
      {notice && <p className="hm-status ds-notice" role="alert">{notice}</p>}

      <div className="ds-grid">
        <section className="hm-panel ds-stage-panel" aria-label={t("stage")}>
          <div className="ds-toolbar" role="toolbar" aria-label={t("add")}>
            <span>{t("add")}</span>
            {/* Barcodes and 2D codes are added by format, chosen from a list; the most used come first. */}
            {(["barcode", "qr"] as const).map((kind) => (
              <select key={kind} className="ds-add-select" data-add={kind} aria-label={t(kind)} value=""
                onChange={(event) => { if (event.target.value) add(kind, undefined, event.target.value); }}>
                <option value="" disabled hidden>{t(kind)} ▾</option>
                {types.filter((type) => !!type.twoDimensional === (kind === "qr")).map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
              </select>
            ))}
            {(["text", "image", "rect", "line", "dashed"] as const).map((kind) => (
              <button key={kind} data-add={kind} onClick={() => (kind === "image" ? picture.current?.click() : add(kind))}>{t(kind)}</button>
            ))}
          </div>
          {/* Positions are measured from the left whatever the page's direction. */}
          <div className="ds-stage" ref={stage} dir="ltr" onPointerDown={() => setSelected(null)}>
            <div className="ds-label" data-testid="design-label" style={{ width: label.width * scale, height: label.height * scale }}>
              <div className="ds-art" dangerouslySetInnerHTML={{ __html: view.svg.replace(/width="[\d.]+mm" height="[\d.]+mm"/, 'width="100%" height="100%"') }} />
              {label.elements.map((element, index) => (
                <div key={element.id} className="ds-box" role="button" tabIndex={0}
                  data-element={element.id} data-kind={element.kind}
                  data-selected={element.id === selected} data-issue={issueFor(element.id)?.code}
                  aria-label={describe(element, index)} aria-pressed={element.id === selected}
                  style={{ left: element.x * scale, top: element.y * scale, width: element.w * scale, height: element.h * scale }}
                  onPointerDown={(event) => begin(event, element, null)} onPointerMove={during} onPointerUp={end} onPointerCancel={end}
                  onFocus={() => setSelected(element.id)} onKeyDown={(event) => keys(event, element)}>
                  {element.id === selected && HANDLES.filter((handle) => element.kind !== "line" || handle === "e" || handle === "w" || element.rotation % 180 !== 0).map((handle) => (
                    <span key={handle} className="ds-handle" data-handle={handle}
                      onPointerDown={(event) => begin(event, element, handle)} onPointerMove={during} onPointerUp={end} onPointerCancel={end} />
                  ))}
                </div>
              ))}
              {guides.x !== undefined && <i className="ds-guide ds-guide-x" style={{ left: guides.x * scale }} />}
              {guides.y !== undefined && <i className="ds-guide ds-guide-y" style={{ top: guides.y * scale }} />}
            </div>
          </div>
          {label.rows.length > 0 && (
            // The arrows go round: past the last row comes the first again.
            <div className="ds-rows" dir="ltr" role="group" aria-label={t("previewRow")}>
              <button aria-label={t("previous")} data-testid="design-row-previous" disabled={label.rows.length < 2} onClick={() => setRow((shown + label.rows.length - 1) % label.rows.length)}>←</button>
              <span data-testid="design-row" aria-live="polite">{shown + 1}/{label.rows.length}</span>
              <button aria-label={t("next")} data-testid="design-row-next" disabled={label.rows.length < 2} onClick={() => setRow((shown + 1) % label.rows.length)}>→</button>
              <button className="ds-print-one" data-testid="design-send-one" onClick={() => setSingle({ row: shown, ask: Date.now() })}>{t("printPage")}</button>
            </div>
          )}
          {narrow && stepNoteBox}
          <p className="hm-hint">{t("stageHelp")}</p>
          {view.issues.length > 0 && (
            <div className="ds-issues" data-testid="design-issues">
              <h2>{t("issues")}</h2>
              <ul>
                {view.issues.map((issue, index) => {
                  const at = label.elements.findIndex((element) => element.id === issue.id);
                  return (
                    <li key={index} data-code={issue.code}>
                      <button onClick={() => setSelected(issue.id)}>{describe(label.elements[at], at)}</button> {message(issue)}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <PrinterPanel language={language} count={labelCount(label)} prepare={zpl} single={single}
            summary={t("sendSummary", String(label.dpi), `${label.width} × ${label.height}`)} />
          <div className="ds-export">
            <h2>{t("export")}</h2>
            <div className="hm-row ds-buttons">
              <button className="hm-primary" onClick={print} data-testid="design-print">{t("print")}{label.rows.length > 1 ? ` (${label.rows.length})` : ""}</button>
              <button onClick={svgFile} data-testid="design-svg">{t("svg")}</button>
              <button onClick={pngFile} data-testid="design-png">{t("png")}</button>
            </div>
            <p className="hm-hint">{t("printHelp")} {label.rows.length > 1 ? t("one") : ""}</p>
          </div>
        </section>

        <div className="hm-editor">
          {!narrow && stepNoteBox}
          <section className="hm-panel" data-testid="design-properties">
            <h2>{t("selected")}</h2>
            {!current && <p className="hm-hint">{t("nothing")}</p>}
            {current && <p className="ds-which" data-testid="design-which">{describe(current, label.elements.indexOf(current))}</p>}
            {current && (
              <div className="ds-fields" data-panel={panelOf(current)} data-testid="design-panel">
                {settingsPanel(current)}
              </div>
            )}
          </section>

          <section className="hm-panel">
            <h2>{t("label")}</h2>
            <div className="ds-fields">
              <label>{t("name")}<input value={label.name} maxLength={120} onChange={(event) => change({ ...label, name: event.target.value })} /></label>
              {lockPaperSize ? <p className="hm-hint" data-testid="design-locked-paper">{t("size")}: {label.width} × {label.height} mm</p> : <>
              <label>{t("size")}
                <select value={custom ? "custom" : String(size)} data-testid="design-size" onChange={(event) => {
                  if (event.target.value === "custom") {
                    setCustomSize(true);
                    // The fields appear with this render; go to the first once they are there.
                    setTimeout(() => { customWidth.current?.focus(); customWidth.current?.select(); });
                    return;
                  }
                  const chosen = SIZES[Number(event.target.value)];
                  setCustomSize(false);
                  if (chosen) change({ ...label, width: chosen[0], height: chosen[1] });
                }}>
                  {SIZES.map(([w, h], index) => <option key={index} value={index}>{w} × {h} mm</option>)}
                  <option value="custom">{t("custom")}</option>
                </select>
              </label>
              {custom && (
                <div className="ds-four" data-testid="design-custom-size">
                  <label>{t("width")}
                    <input ref={customWidth} type="number" inputMode="decimal" value={label.width} min={LIMITS.side[0]} max={LIMITS.side[1]} step={0.5}
                      onChange={(event) => {
                        const next = Number(event.target.value);
                        if (event.target.value !== "" && Number.isFinite(next) && next >= LIMITS.side[0] && next <= LIMITS.side[1]) change({ ...label, width: next });
                      }} />
                  </label>
                  <label>{t("height")}{number(label.height, (height) => change({ ...label, height }), LIMITS.side[0], LIMITS.side[1])}</label>
                </div>
              )}
              </>}
              <label>{t("dpi")}
                <select value={label.dpi} disabled={lockResolution} data-testid="design-dpi" onChange={(event) => change({ ...label, dpi: Number(event.target.value) as Dpi })}>
                  {DPIS.map((dpi) => <option key={dpi} value={dpi}>{dpi} dpi</option>)}
                </select>
              </label>
              <p className="hm-hint">{t("dpiHelp")}</p>
            </div>
          </section>

          {/* From the batch tool the data is the batch's: no table of its own to paste here. */}
          {!onApply && <section className="hm-panel">
            <h2>{t("data")}</h2>
            <p className="hm-hint">{t("dataHelp")}</p>
            {label.rows.length > 0 ? (
              <div className="ds-fields">
                <p data-testid="design-table"><strong>{label.rows.length}</strong> {t("rowsReady")}</p>
                {/* Column names are never cut short; the values are, and the table scrolls sideways. */}
                <div className="ds-table" dir="ltr" tabIndex={0} role="region" aria-label={t("tableView")} data-testid="design-table-view">
                  <table>
                    <thead>
                      <tr><th scope="col" className="ds-table-n">#</th>{label.columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr>
                      <tr className="ds-table-fields"><th />{label.columns.map((column) => <th key={column} scope="col"><code>{`\${${column}}`}</code></th>)}</tr>
                    </thead>
                    <tbody>
                      {label.rows.map((cells, index) => (
                        <tr key={index} data-current={index === shown} onClick={() => setRow(index)}>
                          <td className="ds-table-n">{index + 1}</td>
                          {label.columns.map((column, at) => <td key={column} title={cells[at]}>{cells[at]}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="hm-hint">{t("tableViewHelp")}</p>
                <button onClick={() => { change({ ...label, columns: [], rows: [] }); setRow(0); }}>{t("removeTable")}</button>
              </div>
            ) : (
              <div className="ds-fields">
                <textarea rows={5} value={table} placeholder={t("dataPlaceholder")} data-testid="design-paste" aria-label={t("data")} onChange={(event) => setTable(event.target.value)} />
                <button disabled={!table.trim()} data-testid="design-use-table" onClick={() => {
                  try {
                    const next = tableFrom(parseTable(table));
                    if (!next.rows.length) throw Error(t("tableError"));
                    change({ ...label, ...next });
                    setRow(0);
                    setTable("");
                  } catch (error) {
                    explain(error);
                  }
                }}>{t("useTable")}</button>
                <label className="ds-file">
                  {t("chooseTable")}
                  <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" data-testid="design-table-file" onChange={async (event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file) return;
                    try {
                      if (file.size > 2_000_000) throw new DesignError("tooManyRows");
                      const next = tableFrom(parseTable(await file.text()));
                      if (!next.rows.length) throw Error(t("tableError"));
                      change({ ...label, ...next });
                      setRow(0);
                      setTable("");
                    } catch (error) {
                      explain(error);
                    }
                  }} />
                </label>
              </div>
            )}
          </section>}
        </div>
      </div>
    </div>
  );
}
