import {feedbackRequest} from "./feedback";
import {readPrinterInfo,sendPrinter} from "./warehouse-printer";
import { Usage, post } from "./usage";
import { Updates, askSite } from "./updates";
import barcodeCatalog from "../src/core/catalog.json" with { type: "json" };
import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  protocol,
  net,
  session,
  Menu,
  clipboard,
  nativeImage,
  ClipboardItem,
  shell,
  screen,
} from "electron";
import { readFile, writeFile, rename, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { validateProject, type Project } from "../src/core/model";
import { NATIVE_ERROR } from "../src/core/failure";
import { languages, negotiateLanguage, translate } from "../src/i18n";
let main: BrowserWindow;
let saving = Promise.resolve();
const root = path.join(__dirname, "../dist");
const testMode = !!process.env.BARCODEMATE_TEST_DIR;
if (testMode) app.setPath("userData", process.env.BARCODEMATE_TEST_DIR!);
protocol.registerSchemesAsPrivileged([
  {
    scheme: "barcodemate",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);
const dataFile = (name: string) => path.join(app.getPath("userData"), name);
async function atomic(file: string, data: string | Buffer) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + `.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, data, { mode: 0o600 });
  await rename(temp, file);
}
/**
 * A failure reported by Chromium's printing layer, which gives a bare word
 * ("failed") and no code. The name crosses IPC inside the message, so the
 * renderer can count it as "native" rather than as a defect in our code.
 */
const native = (message: string) =>
  Object.assign(Error(message), { name: NATIVE_ERROR });
function safeHandler(name: string, callback: (...args: any[]) => unknown) {
  ipcMain.handle(name, (event, ...args) => {
    if (
      event.sender !== main.webContents ||
      event.senderFrame?.url !== "barcodemate://app/index.html"
    )
      throw Error("Untrusted request.");
    return callback(...args);
  });
}
// Anonymous usage counts. The catalogue supplies the only barcode ids that may
// be sent, so a format that does not exist cannot be reported.
let usage: Usage | undefined;
const usageCounter = () =>
  (usage ??= new Usage(
    {
      read: (name) => readJSON(dataFile(name)),
      write: (name, data) => atomic(dataFile(name), data),
    },
    new Set(barcodeCatalog.map((type) => type.id)),
    // Tests start from a profile that has agreed to the notice, so sending
    // nothing has to be a property of the build, not of each test.
    testMode ? async () => { throw new Error("No network in tests"); } : post,
  ));
// A version check against our own site, at most daily. It sends nothing
// about this machine, and can be switched off in About.
let updates: Updates | undefined;
const updateNotice = () =>
  (updates ??= new Updates(
    {
      read: (name) => readJSON(dataFile(name)),
      write: (name, data) => atomic(dataFile(name), data),
    },
    app.getVersion(),
    // The acceptance suite must never reach the real website: a test run that
    // asked would count as traffic, and a test that depended on the answer
    // would fail whenever the site changed or was unreachable.
    testMode ? async () => { throw new Error("No network in tests"); } : askSite,
  ));
async function readJSON(file: string) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
// Print documents wait here for the print window to fetch them once. They are
// served by the app's own scheme instead of a data: URL, which Chromium caps at
// about 2 MB: 138 labels on an A4 sheet were already too long to load.
const printDocuments = new Map<string, string>();
function secureWindow(options: Electron.BrowserWindowConstructorOptions = {}) {
  const w = new BrowserWindow({
    ...options,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      ...options.webPreferences,
    },
  });
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.webContents.on("will-attach-webview", (e) => e.preventDefault());
  return w;
}
app.whenReady().then(async () => {
  protocol.handle("barcodemate", async (request) => {
    const u = new URL(request.url);
    if (u.hostname === "print") {
      const html = printDocuments.get(u.pathname.slice(1));
      return html === undefined
        ? new Response("Not found", { status: 404 })
        : new Response(html, {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
            },
          });
    }
    if (u.hostname !== "app") return new Response("Not found", { status: 404 });
    let decoded: string;
    try {
      decoded = decodeURIComponent(u.pathname);
    } catch {
      return new Response("Invalid path", { status: 400 });
    }
    const target = path.resolve(root, "." + decoded);
    if (!target.startsWith(root + path.sep))
      return new Response("Forbidden", { status: 403 });
    try {
      const mime: Record<string, string> = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".wasm": "application/wasm",
        ".woff2": "font/woff2",
        ".woff": "font/woff",
        ".png": "image/png",
        ".svg": "image/svg+xml",
        ".txt": "text/plain; charset=utf-8",
        ".map": "application/json",
      };
      return new Response(new Uint8Array(await readFile(target)), {
        headers: {
          "Content-Type":
            mime[path.extname(target)] || "application/octet-stream",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
  const homeEndpoint = process.env.BARCODEMATE_HOME_API ?? "https://barcodemate.com";
  const homeEnabled =
    /^https:\/\//.test(homeEndpoint) ||
    /^http:\/\/127\.0\.0\.1:\d+$/.test(homeEndpoint);
  session.defaultSession.setPermissionRequestHandler(
    (w, permission, callback, details) =>
      callback(
        homeEnabled &&
          w === main?.webContents &&
          permission === "media" &&
          details.requestingUrl === "barcodemate://app/index.html" &&
          "mediaTypes" in details &&
          details.mediaTypes?.every((t: string) => t === "audio") === true,
      ),
  );
  session.defaultSession.setPermissionCheckHandler(
    (w, permission, origin, details) =>
      homeEnabled &&
      w === main?.webContents &&
      permission === "media" &&
      origin === "barcodemate://app" &&
      details.mediaType === "audio",
  );
  const homeRequest = async (suffix: string, body?: unknown) => {
    if (!homeEnabled) {
      if (!body) return { voice: false };
      throw Error("Voice service is not configured.");
    }
    const serialized = body ? JSON.stringify(body) : undefined;
    if (serialized && serialized.length > 8_100_000)
      throw Error("Audio is too large.");
    const response = await fetch(homeEndpoint + "/api/home-labels/" + suffix, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Origin: homeEndpoint },
      body: serialized,
      signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) throw Error("Voice service is unavailable.");
    return response.json();
  };
  safeHandler("warehouse:check", (address) => readPrinterInfo(address, testMode));
  safeHandler("warehouse:send", (address, zpl, dpi) => sendPrinter(address, zpl, dpi, testMode));
  const feedbackEndpoint = testMode && process.env.BARCODEMATE_FEEDBACK_API ? process.env.BARCODEMATE_FEEDBACK_API : "https://barcodemate.com";
  safeHandler("feedback:request", (method:unknown,path:unknown,body?:unknown,files?:unknown) => feedbackRequest(feedbackEndpoint,app.getVersion(),method,path,body,files));
  safeHandler("home:capabilities", () => homeRequest("capabilities"));
  safeHandler("home:voice", (body: unknown) => homeRequest("voice", body));
  safeHandler("home:pair", async (method: string, path: string, token?: string, body?: unknown) => {
    if (!homeEnabled || !["GET","POST","PUT","DELETE"].includes(method)
      || typeof path !== "string" || !/^(|\/join|\/[A-Za-z0-9_-]{32}(\?since=[0-9]+)?)$/.test(path)
      || (token !== undefined && !/^[A-Za-z0-9_-]{32}$/.test(token))) throw Error("Invalid pairing request");
    const serialized=body === undefined ? undefined : JSON.stringify(body);
    if(serialized && Buffer.byteLength(serialized)>262144)throw Error("Project too large");
    const response=await fetch(homeEndpoint+"/api/home-labels/sessions"+path,{
      method,headers:{"Content-Type":"application/json",Origin:homeEndpoint,...(token?{Authorization:"Bearer "+token}:{})},
      body:serialized,signal:AbortSignal.timeout(12000),redirect:"error",
    });
    return {status:response.status,data:await response.json().catch(()=>({}))};
  });
  session.defaultSession.webRequest.onBeforeRequest((details, callback) =>
    callback({
      cancel: !/^(barcodemate:|data:|blob:|devtools:)/.test(details.url),
    }),
  );
  main = secureWindow({
    width: 1440,
    height: 960,
    minWidth: 1080,
    minHeight: 720,
    // Automated tests open the window in the top-left corner, out of the way
    // of whoever is working on the same screen, instead of centred over it.
    ...(testMode
      ? { x: screen.getPrimaryDisplay().workArea.x, y: screen.getPrimaryDisplay().workArea.y }
      : {}),
    title: "BarcodeMate",
    backgroundColor: "#f5f7fb",
    show: false,
    autoHideMenuBar: process.platform === "win32",
  });
  main.once("ready-to-show", () => main.show());
  let uiLanguage = negotiateLanguage([app.getLocale()]);
  try {
    const saved = await readJSON(dataFile("language.json"));
    if (languages.some((l) => l.code === saved?.language))
      uiLanguage = saved.language;
  } catch {
    /* A corrupt language preference must not block startup. */
  }
  const M = (source: string) => translate(uiLanguage, source);
  const action = (id: string) => () => main.webContents.send("menu", id);
  const updateMenu = () =>
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(process.platform === "darwin"
          ? [
              {
                label: "BarcodeMate",
                submenu: [
                  { label: M("About BarcodeMate"), role: "about" as const },
                  { type: "separator" as const },
                  { label: M("Hide BarcodeMate"), role: "hide" as const },
                  { label: M("Quit BarcodeMate"), role: "quit" as const },
                ],
              },
            ]
          : []),
        {
          label: M("File"),
          submenu: [
            {
              label: M("New project"),
              accelerator: "CmdOrCtrl+N",
              click: action("new"),
            },
            {
              label: M("Open project…"),
              accelerator: "CmdOrCtrl+O",
              click: action("open"),
            },
            {
              label: M("Save project…"),
              accelerator: "CmdOrCtrl+S",
              click: action("save"),
            },
            { type: "separator" },
            {
              label: M("Import data…"),
              accelerator: "CmdOrCtrl+I",
              click: action("import"),
            },
            {
              label: M("Print labels…"),
              accelerator: "CmdOrCtrl+P",
              click: action("print"),
            },
            ...(process.platform === "darwin"
              ? []
              : [{ label: M("Quit BarcodeMate"), role: "quit" as const }]),
          ],
        },
        {
          label: M("Edit"),
          submenu: [
            {
              label: M("Undo"),
              accelerator: "CmdOrCtrl+Z",
              click: action("undo"),
            },
            {
              label: M("Redo"),
              accelerator: "CmdOrCtrl+Shift+Z",
              click: action("redo"),
            },
            { type: "separator" },
            { label: M("Cut"), role: "cut" },
            { label: M("Copy"), role: "copy" },
            { label: M("Paste"), role: "paste" },
            { label: M("Select all"), role: "selectAll" },
          ],
        },
        {
          label: M("View"),
          submenu: [
            { label: M("Actual size"), role: "resetZoom" },
            { label: M("Zoom in"), role: "zoomIn" },
            { label: M("Zoom out"), role: "zoomOut" },
            { label: M("Toggle full screen"), role: "togglefullscreen" },
          ],
        },
      ]),
    );
  updateMenu();
  let languageSaving = Promise.resolve();
  safeHandler("language:set", async (language: unknown) => {
    if (
      typeof language !== "string" ||
      !languages.some((l) => l.code === language)
    )
      throw Error("Invalid language.");
    uiLanguage = language;
    updateMenu();
    languageSaving = languageSaving
      .catch(() => {})
      .then(() =>
        atomic(dataFile("language.json"), JSON.stringify({ language })),
      );
    await languageSaving;
  });
  safeHandler("usage:state", () => usageCounter().current());
  safeHandler("usage:accept", () => usageCounter().accept());
  safeHandler("usage:track", (event: unknown, type: unknown) =>
    usageCounter().track(String(event), String(type)));
  safeHandler("usage:sent", () => usageCounter().sent());
  safeHandler("usage:forget", () => usageCounter().forget());
  safeHandler("updates:state", () => updateNotice().current());
  safeHandler("updates:check", () => updateNotice().check());
  safeHandler("updates:allow", (enabled: unknown) => updateNotice().allow(enabled === true));
  safeHandler("updates:dismiss", () => updateNotice().dismiss());
  // The only address this app will ever hand to a browser. The renderer picks
  // nothing: the host and path are fixed here and the language must be one we
  // ship, so a compromised page cannot turn this into an open redirect.
  safeHandler("updates:openPage", async () => {
    const code = languages.some((l) => l.code === uiLanguage) ? uiLanguage : "en";
    await shell.openExternal("https://barcodemate.com/" + code + "/desktop/");
  });
  safeHandler("info", () => ({
    platform: process.platform,
    version: app.getVersion(),
    locale: app.getLocale(),
    language: uiLanguage,
    dataPath: app.getPath("userData"),
  }));
  safeHandler("project:open", async () => {
    const res = await dialog.showOpenDialog(main, {
      filters: [
        { name: M("BarcodeMate project"), extensions: ["barcodemate", "json"] },
      ],
      properties: ["openFile"],
    });
    if (res.canceled) return null;
    const file = res.filePaths[0];
    if ((await stat(file)).size > 25_000_000)
      throw Error("Project exceeds 25 MB.");
    return {
      project: validateProject(await readJSON(file)),
      name: path.basename(file),
    };
  });
  safeHandler("project:save", async (value: unknown) => {
    const project = validateProject(value);
    const res = await dialog.showSaveDialog(main, {
      defaultPath: project.name.replace(/[<>:"/\\|?*]/g, "-") + ".barcodemate",
      filters: [
        { name: M("BarcodeMate project"), extensions: ["barcodemate"] },
      ],
    });
    if (res.canceled || !res.filePath) return null;
    await atomic(res.filePath, JSON.stringify(project, null, 2));
    return path.basename(res.filePath);
  });
  safeHandler("library:load", async () => {
    const data = await readJSON(dataFile("library.json"));
    if (!data) return [];
    if (!Array.isArray(data)) throw Error("Library could not be read.");
    return data.map(validateProject);
  });
  safeHandler("library:save", async (values: unknown) => {
    if (!Array.isArray(values) || values.length > 10000)
      throw Error("Invalid project library.");
    const projects = values.map(validateProject);
    await atomic(dataFile("library.json"), JSON.stringify(projects));
  });
  safeHandler("recover", async () => {
    // Tests stand in for a slow start (a virus scan on Windows) to check that early edits are kept.
    const slow = Number(process.env.BARCODEMATE_TEST_DIR && process.env.BARCODEMATE_TEST_SLOW_START);
    if (slow > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(slow, 10_000)));
    const p = await readJSON(dataFile("recovery.json"));
    return p ? validateProject(p) : null;
  });
  safeHandler("autosave", (value: unknown) => {
    const p = validateProject(value);
    saving = saving
      .catch(() => {})
      .then(() => atomic(dataFile("recovery.json"), JSON.stringify(p)));
    return saving;
  });
  // The folder of the last file imported: a copy marked with its problems is offered beside it.
  let importFolder = "";
  safeHandler("table:import", async () => {
    const res = await dialog.showOpenDialog(main, {
      filters: [
        { name: M("Excel / CSV / TSV / text"), extensions: ["xlsx", "csv", "tsv", "txt"] },
      ],
      properties: ["openFile"],
    });
    if (res.canceled) return null;
    const file = res.filePaths[0];
    if ((await stat(file)).size > 20_000_000)
      throw Error("Import limit is 20 MB.");
    importFolder = path.dirname(file);
    // Decoded in the window, which knows the language and lets the person pick an encoding.
    return { name: path.basename(file), bytes: new Uint8Array(await readFile(file)) };
  });
  safeHandler(
    "table:report",
    async (p: { name: string; bytes: Uint8Array; extension: string }) => {
      if (
        !p ||
        !["xlsx", "csv", "tsv", "txt"].includes(p.extension) ||
        !(p.bytes instanceof Uint8Array) ||
        p.bytes.length > 64_000_000 ||
        typeof p.name !== "string"
      )
        throw Error("Invalid export.");
      const res = await dialog.showSaveDialog(main, {
        defaultPath: path.join(importFolder || app.getPath("documents"), path.basename(p.name)),
        filters: [{ name: p.extension.toUpperCase(), extensions: [p.extension] }],
      });
      if (res.canceled || !res.filePath) return null;
      await atomic(res.filePath, Buffer.from(p.bytes));
      // Opened in Excel (or whatever opens it) right away: that is the point of saving it.
      if (!testMode) {
        const failed = await shell.openPath(res.filePath);
        if (failed) return { name: path.basename(res.filePath), opened: false };
      }
      return { name: path.basename(res.filePath), opened: !testMode };
    },
  );
  safeHandler(
    "file:save",
    async (p: { name: string; bytes: Uint8Array; extension: string }) => {
      if (
        !p ||
        ![
          "svg",
          "png",
          "jpeg",
          "jpg",
          "gif",
          "bmp",
          "tiff",
          "pdf",
          "zip",
          "csv",
          "json",
          "zpl",
        ].includes(p.extension) ||
        !(p.bytes instanceof Uint8Array) ||
        p.bytes.length > 256_000_000 ||
        typeof p.name !== "string"
      )
        throw Error("Invalid export.");
      const res = await dialog.showSaveDialog(main, {
        defaultPath: path.basename(p.name),
        filters: [
          { name: p.extension.toUpperCase(), extensions: [p.extension] },
        ],
      });
      if (res.canceled || !res.filePath) return null;
      await atomic(res.filePath, Buffer.from(p.bytes));
      return path.basename(res.filePath);
    },
  );
  safeHandler("clipboard:text", (text: string) => {
    if (typeof text !== "string" || text.length > 100000)
      throw Error("Invalid text.");
    return clipboard.writeText(text);
  });
  safeHandler("clipboard:image", (bytes: Uint8Array) => {
    if (!(bytes instanceof Uint8Array) || bytes.length > 40_000_000)
      throw Error("Invalid clipboard image.");
    const img = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (img.isEmpty()) throw Error("Invalid image.");
    return clipboard.write([
      new ClipboardItem({
        "image/png": new Blob([new Uint8Array(img.toPNG())], {
          type: "image/png",
        }),
      }),
    ]);
  });
  safeHandler(
    "print",
    async (p: {
      html: string;
      width: number;
      height: number;
      pdf: boolean;
      name: string;
    }) => {
      if (
        !p ||
        typeof p.html !== "string" ||
        p.html.length > 100_000_000 ||
        !Number.isFinite(p.width) ||
        !Number.isFinite(p.height) ||
        p.width < 5 ||
        p.width > 1500 ||
        p.height < 5 ||
        p.height > 1500
      )
        throw Error("Invalid print document.");
      // The print renderer has no preload, no Node, no JavaScript and no network access.
      const w = secureWindow({
        show: false,
        webPreferences: {
          preload: undefined,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          javascript: false,
        },
      });
      const id = randomUUID();
      printDocuments.set(id, p.html);
      try {
        await w.loadURL(`barcodemate://print/${id}`);
        if (p.pdf) {
          const out = await w.webContents
            .printToPDF({
              printBackground: true,
              preferCSSPageSize: true,
              margins: { top: 0, bottom: 0, left: 0, right: 0 },
            })
            .catch((e: unknown) => {
              throw native(e instanceof Error ? e.message : String(e));
            });
          const res = await dialog.showSaveDialog(main, {
            defaultPath: path.basename(p.name) + ".pdf",
            filters: [{ name: "PDF", extensions: ["pdf"] }],
          });
          if (res.canceled || !res.filePath) return null;
          await atomic(res.filePath, out);
          return path.basename(res.filePath);
        }
        return await new Promise<string | null>((resolve, reject) =>
          w.webContents.print(
            {
              silent: false,
              printBackground: true,
              margins: { marginType: "none" },
              pageSize: {
                width: Math.round(p.width * 1000),
                height: Math.round(p.height * 1000),
              },
            },
            (ok, error) =>
              ok
                ? resolve("printed")
                : error === "cancelled"
                  ? resolve(null)
                  : reject(native(error)),
          ),
        );
      } finally {
        printDocuments.delete(id);
        w.destroy();
      }
    },
  );
  await main.loadURL("barcodemate://app/index.html");
  app.on("activate", () => {
    if (main && !main.isDestroyed()) main.show();
  });
});
app.on("window-all-closed", () => app.quit());
