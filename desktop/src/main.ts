import { app, BrowserWindow, dialog, ipcMain, session } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

interface Core { child: ChildProcess; port: number; token: string }

let core: Core | null = null;
let win: BrowserWindow | null = null;
/** The folder the native dialog last returned; the only one set-data-dir will accept. */
let chosenFolder: string | null = null;

const settingsPath = () => join(app.getPath("userData"), "settings.json");

function readSettings(): { dataDir?: string } {
  try {
    return JSON.parse(readFileSync(settingsPath(), "utf8")) as { dataDir?: string };
  } catch {
    return {};
  }
}

const dataDir = () => {
  const d = readSettings().dataDir;
  return d && isAbsolute(d) ? d : app.getPath("userData");
};

/** Where the built core lives: next to the app when packaged, in the repository when run from source. */
function coreRoot(): string {
  return app.isPackaged ? process.resourcesPath : join(__dirname, "..", "..");
}

async function startCore(): Promise<Core> {
  const cli = join(coreRoot(), "dist", "cli.js");
  if (!existsSync(cli)) throw new Error(`The core is not built (${cli}). Run npm run build in the repository root.`);
  mkdirSync(dataDir(), { recursive: true });
  // The app's own binary runs the core as plain Node, so nothing needs to be installed on the machine.
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1", CASEPILOT_DATA_DIR: dataDir() };
  const child = spawn(process.execPath, [cli, "serve", "--exit-on-stdin-close"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr?.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });

  const { port, token } = await new Promise<{ port: number; token: string }>((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("The core did not start in time.")), 20_000);
    child.stdout?.on("data", (d: Buffer) => {
      buf += d.toString();
      const line = buf.split("\n")[0];
      if (buf.includes("\n") && line) {
        try {
          const j = JSON.parse(line) as { port: number; token: string };
          clearTimeout(timer);
          resolve(j);
        } catch {
          clearTimeout(timer);
          reject(new Error(`The core printed something unexpected: ${line}`));
        }
      }
    });
    child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`The core exited with code ${code}. ${stderr}`)); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
  });

  const c: Core = { child, port, token };
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) return c;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill();
  throw new Error("The core did not answer /health.");
}

function stopCore(): void {
  if (core && !core.child.killed) core.child.kill();
  core = null;
}

const ALLOWED: Array<[string, RegExp]> = [
  ["GET", /^\/(health|queue|settings)$/],
  ["GET", /^\/(cases|audit)\/[A-Za-z0-9_-]{1,32}$/],
  ["GET", /^\/proposals(\?status=(pending|all))?$/],
  ["POST", /^\/run\/[A-Za-z0-9_-]{1,32}$/],
  ["POST", /^\/proposals\/prp_[a-z0-9]+\/(approve|reject)$/],
];

function registerIpc(): void {
  ipcMain.handle("api", async (_e, method: string, path: string, body?: unknown) => {
    if (!core) return { status: 503, body: { error: "The core is not running." } };
    if (!ALLOWED.some(([m, re]) => m === method && re.test(path))) return { status: 400, body: { error: "Route not allowed." } };
    const decision = /^\/proposals\/(prp_[a-z0-9]+)\/(approve|reject)$/.exec(path);
    if (decision && method === "POST") {
      // A native dialog the page cannot click: no page script can approve or reject on its own.
      const by = typeof (body as { by?: unknown } | undefined)?.by === "string" ? (body as { by: string }).by.trim().slice(0, 80) : "";
      if (!by) return { status: 400, body: { error: "Say who is deciding: a name is required." } };
      const all = await fetch(`http://127.0.0.1:${core.port}/proposals?status=all`, { headers: { "X-CasePilot-Token": core.token } }).then((x) => x.json()).catch(() => ({ proposals: [] })) as { proposals: Array<{ id: string; caseNumber: string; request: Record<string, unknown> }> };
      const p = all.proposals.find((x) => x.id === decision[1]);
      if (!p) return { status: 404, body: { error: `No proposal ${decision[1]}.` } };
      const what = p.request.kind === "comment" ? `${p.request.isPublic ? "Public reply" : "Internal note"}: ${String(p.request.body)}` : p.request.kind === "update" ? `Change fields: ${JSON.stringify(p.request.fields)}` : `Close the case: ${String(p.request.reason)}`;
      const opts = { type: "question" as const, buttons: [decision[2] === "approve" ? "Approve" : "Reject", "Cancel"], defaultId: 1, cancelId: 1, message: `${decision[2] === "approve" ? "Approve" : "Reject"} this write on case ${p.caseNumber} as ${by}?`, detail: what.slice(0, 1200) };
      const answer = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
      if (answer.response !== 0) return { status: 409, body: { error: "Cancelled." } };
    }
    const r = await fetch(`http://127.0.0.1:${core.port}${path}`, {
      method,
      headers: { "X-CasePilot-Token": core.token, ...(method !== "GET" ? { "Content-Type": "application/json" } : {}) },
      ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  });
  ipcMain.handle("choose-folder", async () => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
    chosenFolder = r.canceled ? null : (r.filePaths[0] ?? null);
    return chosenFolder;
  });
  ipcMain.handle("set-data-dir", async (_e, dir: string) => {
    if (typeof dir !== "string" || !chosenFolder || dir !== chosenFolder) return { ok: false, error: "Choose a folder with the Choose button." };
    chosenFolder = null;
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(settingsPath(), JSON.stringify({ ...readSettings(), dataDir: dir }, null, 2));
      stopCore();
      core = await startCore();
      win?.reload();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

function openWindow(): void {
  win = new BrowserWindow({
    width: 1100,
    height: 780,
    title: "CasePilot",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: join(__dirname, "preload.js") },
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  void win.loadFile(join(__dirname, "renderer", "index.html"));
}

async function smoke(): Promise<void> {
  const c = await startCore();
  try {
    const health = (await (await fetch(`http://127.0.0.1:${c.port}/health`)).json()) as { ok: boolean; mode: string };
    const noToken = (await fetch(`http://127.0.0.1:${c.port}/queue`)).status;
    const queue = await fetch(`http://127.0.0.1:${c.port}/queue`, { headers: { "X-CasePilot-Token": c.token } });
    if (!health.ok || noToken !== 401 || !queue.ok) throw new Error("smoke checks failed");
    console.log(`smoke ok: mode=${health.mode}, queue without token=${noToken}, queue with token=${queue.status}`);
  } finally {
    c.child.kill();
  }
}

if (process.argv.includes("--smoke")) {
  app.whenReady().then(() => smoke()).then(() => app.exit(0), (e: unknown) => { console.error(e instanceof Error ? e.message : String(e)); app.exit(1); });
} else {
  if (!app.requestSingleInstanceLock()) app.quit();
  app.on("before-quit", stopCore);
  process.on("exit", stopCore);
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    registerIpc();
    try {
      core = await startCore();
    } catch (e) {
      dialog.showErrorBox("CasePilot could not start", e instanceof Error ? e.message : String(e));
      app.quit();
      return;
    }
    openWindow();
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) openWindow(); });
  });
  app.on("window-all-closed", () => app.quit());
}
