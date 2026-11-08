import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SalesforceClient } from "../salesforce/client.js";
import type { ProposalStore } from "../proposals.js";
import { runCase, type RunRecord } from "../agent/run.js";
import type { CaseModel } from "../agent/model.js";

/**
 * The core as a local HTTP API, for a desktop shell (or any local client) to drive. It has no UI and no
 * Electron code. Same locks as the approval page: 127.0.0.1 only, a random token on every request except
 * /health, and a Host check against DNS rebinding. Approve and reject go through ProposalStore, the same
 * path as `casepilot approve`; the policy is re-checked and a write is applied once. There is no route that
 * writes to Salesforce except those two.
 */
export interface ServeOptions {
  sf: SalesforceClient;
  store: ProposalStore;
  dataDir: string;
  version: string;
  /** Builds a model for one run. Scripted unless configured. */
  makeModel: () => CaseModel;
  /** The model route shown read-only in settings. */
  modelRoute?: string;
  port?: number;
  token?: string;
}

export interface ServeHandle {
  url: string;
  port: number;
  token: string;
  close(): Promise<void>;
}

export const CONFIG_FILE = "casepilot.config.json";

export interface FileConfig {
  salesforce?: "fixture" | "rest";
  env?: Record<string, string>;
}

/** Reads the one optional config file in the data dir. Missing or unreadable means no config. */
export function readConfig(dataDir: string): FileConfig {
  const p = join(dataDir, CONFIG_FILE);
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8")) as FileConfig;
  } catch {
    return {};
  }
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end(JSON.stringify(body));
};

export async function startServe(opts: ServeOptions): Promise<ServeHandle> {
  const token = opts.token ?? randomBytes(24).toString("base64url");
  let host = "";

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => json(res, 500, { error: err instanceof Error ? err.message : String(err) }));
  });

  function tokenOk(given: string | undefined): boolean {
    if (!given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.host !== host) return json(res, 421, { error: "Wrong host." });
    const u = new URL(req.url ?? "/", `http://${host}`);
    const method = req.method ?? "GET";
    const path = u.pathname;

    if (method === "GET" && path === "/health") {
      return json(res, 200, { ok: true, version: opts.version, mode: opts.sf.kind, dataDir: opts.dataDir });
    }
    if (!tokenOk(req.headers["x-casepilot-token"] as string | undefined)) return json(res, 401, { error: "missing or wrong token" });
    if (method !== "GET" && !/^application\/json\b/.test(req.headers["content-type"] ?? "")) return json(res, 415, { error: "JSON only" });

    if (method === "GET" && path === "/queue") {
      const cases = await opts.sf.listOpenCases(200);
      const pending = new Map<string, number>();
      for (const p of opts.store.all()) if (p.status === "pending") pending.set(p.caseId, (pending.get(p.caseId) ?? 0) + 1);
      return json(res, 200, { cases: cases.map((c) => ({ caseNumber: c.CaseNumber, subject: c.Subject, status: c.Status, priority: c.Priority, pending: pending.get(c.Id) ?? 0 })) });
    }

    let m = /^\/cases\/([A-Za-z0-9_-]{1,32})$/.exec(path);
    if (method === "GET" && m) {
      const c = await opts.sf.getCaseByNumber(m[1]!);
      if (!c) return json(res, 404, { error: `No case ${m[1]}.` });
      return json(res, 200, { case: { caseNumber: c.CaseNumber, subject: c.Subject, status: c.Status, priority: c.Priority, description: c.Description, isClosed: c.IsClosed }, run: latestRun(opts.dataDir, c.CaseNumber), proposals: opts.store.forCase(c.Id) });
    }

    m = /^\/run\/([A-Za-z0-9_-]{1,32})$/.exec(path);
    if (method === "POST" && m) {
      try {
        const rec = await runCase(m[1]!, { sf: opts.sf, model: opts.makeModel(), store: opts.store, runsDir: join(opts.dataDir, "runs") });
        return json(res, 200, rec);
      } catch (err) {
        return json(res, 404, { error: err instanceof Error ? err.message : String(err) });
      }
    }

    if (method === "GET" && path === "/proposals") {
      const status = u.searchParams.get("status") ?? "pending";
      return json(res, 200, { proposals: opts.store.all().filter((p) => status === "all" || p.status === status) });
    }

    m = /^\/proposals\/(prp_[a-z0-9]+)\/(approve|reject)$/.exec(path);
    if (method === "POST" && m) {
      let body: { by?: unknown; reason?: unknown };
      try {
        body = JSON.parse((await readBody(req)) || "{}") as typeof body;
      } catch {
        return json(res, 400, { error: "Body is not JSON." });
      }
      const by = typeof body.by === "string" ? body.by.trim().slice(0, 80) : "";
      if (!by) return json(res, 400, { error: "Say who is deciding: a name is required." });
      try {
        const p = m[2] === "approve" ? await opts.store.approve(m[1]!, by) : await opts.store.reject(m[1]!, by, typeof body.reason === "string" ? body.reason.slice(0, 500) : undefined);
        return json(res, 200, { id: p.id, status: p.status, detail: p.result?.detail ?? p.error ?? null });
      } catch (err) {
        return json(res, 409, { error: err instanceof Error ? err.message : String(err) });
      }
    }

    m = /^\/audit\/([A-Za-z0-9_-]{1,32})$/.exec(path);
    if (method === "GET" && m) {
      const c = await opts.sf.getCaseByNumber(m[1]!);
      if (!c) return json(res, 404, { error: `No case ${m[1]}.` });
      return json(res, 200, { caseNumber: c.CaseNumber, events: opts.store.readAudit(c.Id) });
    }

    if (path === "/settings" && method === "GET") return json(res, 200, settings());
    return json(res, 404, { error: "Not found." });
  }

  function settings() {
    return { dataDir: opts.dataDir, mode: opts.sf.kind, modelRoute: opts.modelRoute ?? "scripted", modelRouteEditable: false };
  }

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  host = `127.0.0.1:${port}`;
  return {
    url: `http://${host}`,
    port,
    token,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

/** The newest saved run for a case, so the screen can show the draft, triage and what the policy refused. */
function latestRun(dataDir: string, caseNumber: string): RunRecord | null {
  const dir = join(dataDir, "runs");
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith(`_${caseNumber}.json`)).sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs || b.localeCompare(a));
  return files[0] ? (JSON.parse(readFileSync(join(dir, files[0]), "utf8")) as RunRecord) : null;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 16_384) { reject(new Error("Request body too large.")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
