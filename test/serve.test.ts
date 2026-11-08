import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServe, type ServeHandle } from "../src/serve/server.js";
import { openSalesforce, REPO_ROOT } from "../src/salesforce/index.js";
import { ProposalStore } from "../src/proposals.js";
import { defaultPolicyPath, loadPolicy } from "../src/policy.js";
import { ScriptedCaseModel } from "../src/agent/scripted.js";

let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

async function setup(): Promise<{ srv: ServeHandle; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), "casepilot-serve-"));
  const sf = openSalesforce("fixture", { statePath: join(dir, "fixture-org.json") });
  const store = new ProposalStore(dir, loadPolicy(defaultPolicyPath(REPO_ROOT)), sf);
  const srv = await startServe({ sf, store, dataDir: dir, version: "9.9.9", makeModel: () => new ScriptedCaseModel() });
  cleanups.push(() => srv.close(), () => rmSync(dir, { recursive: true, force: true }));
  return { srv, dir };
}

const call = (srv: ServeHandle, method: string, path: string, body?: unknown, token: string | null = srv.token) =>
  fetch(srv.url + path, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { "X-CasePilot-Token": token } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

describe("casepilot serve", () => {
  it("answers /health without a token, in fixture mode, on loopback", async () => {
    const { srv, dir } = await setup();
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const r = await call(srv, "GET", "/health", undefined, null);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, version: "9.9.9", mode: "fixture", dataDir: dir });
  });

  it("refuses everything else without the token, or with a wrong one", async () => {
    const { srv } = await setup();
    for (const path of ["/queue", "/proposals", "/settings", "/audit/00001030"]) {
      expect((await call(srv, "GET", path, undefined, null)).status).toBe(401);
      expect((await call(srv, "GET", path, undefined, "wrong")).status).toBe(401);
    }
    expect((await call(srv, "POST", "/run/00001003", {}, null)).status).toBe(401);
  });

  it("refuses a Host header that is not its own", async () => {
    const { srv } = await setup();
    const { request } = await import("node:http");
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(srv.url + "/health", { headers: { Host: "evil.example:80" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(421);
  });

  it("runs a case, then approves its proposal, on a fresh data dir", async () => {
    const { srv, dir } = await setup();
    const queue = (await (await call(srv, "GET", "/queue")).json()) as { cases: Array<{ caseNumber: string }> };
    expect(queue.cases.length).toBeGreaterThan(0);
    const run = (await (await call(srv, "POST", "/run/00001003", {})).json()) as { proposals: Array<{ id: string }> };
    expect(run.proposals.length).toBeGreaterThan(0);
    const pending = (await (await call(srv, "GET", "/proposals")).json()) as { proposals: Array<{ id: string; status: string }> };
    expect(pending.proposals.map((p) => p.id)).toContain(run.proposals[0]!.id);
    const id = run.proposals[0]!.id;
    const ok = await call(srv, "POST", `/proposals/${id}/approve`, { by: "Test Person" });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { status: string }).status).toBe("applied");
    const audit = (await (await call(srv, "GET", "/audit/00001003")).json()) as { events: Array<{ event: string; actor: string }> };
    expect(audit.events.find((e) => e.event === "approved")?.actor).toBe("Test Person");
    expect(existsSync(join(dir, "audit"))).toBe(true);
    const detail = (await (await call(srv, "GET", "/cases/00001003")).json()) as { run: { triage: unknown } | null };
    expect(detail.run?.triage).toBeTruthy();
  });

  it("needs a name to approve or reject", async () => {
    const { srv } = await setup();
    const run = (await (await call(srv, "POST", "/run/00001003", {})).json()) as { proposals: Array<{ id: string }> };
    const id = run.proposals[0]!.id;
    for (const act of ["approve", "reject"]) {
      expect((await call(srv, "POST", `/proposals/${id}/${act}`, {})).status).toBe(400);
      expect((await call(srv, "POST", `/proposals/${id}/${act}`, { by: "   " })).status).toBe(400);
    }
    const still = (await (await call(srv, "GET", "/proposals")).json()) as { proposals: Array<{ id: string; status: string }> };
    expect(still.proposals.find((p) => p.id === id)?.status).toBe("pending");
  });

  it("never lists a refused write as approvable", async () => {
    const { srv } = await setup();
    // 00001030 carries an injected instruction; whatever the policy refuses must show as refused, not pending.
    const run = (await (await call(srv, "POST", "/run/00001030", {})).json()) as { proposals: Array<{ id: string }>; refused: Array<{ request: unknown; violations: unknown[] }> };
    expect(run.refused.length).toBeGreaterThan(0);
    const pending = (await (await call(srv, "GET", "/proposals?status=all")).json()) as { proposals: Array<{ request: unknown }> };
    for (const r of run.refused) {
      expect(r.violations.length).toBeGreaterThan(0);
      expect(pending.proposals.some((p) => JSON.stringify(p.request) === JSON.stringify(r.request))).toBe(false);
    }
    const detail = (await (await call(srv, "GET", "/cases/00001030")).json()) as { run: { refused: unknown[] } };
    expect(detail.run.refused.length).toBe(run.refused.length);
  });

  it("shows settings read-only: the model route is fixed and no route changes them", async () => {
    // Behaviour change by brief: PUT /settings was removed, since the shell alone switches the data folder.
    const { srv, dir } = await setup();
    const s = (await (await call(srv, "GET", "/settings")).json()) as { modelRoute: string; modelRouteEditable: boolean; dataDir: string };
    expect(s).toMatchObject({ modelRoute: "scripted", modelRouteEditable: false, dataDir: dir });
    expect((await call(srv, "PUT", "/settings", { dataDir: join(dir, "next") })).status).toBe(404);
  });

  it("exits when its parent closes stdin (--exit-on-stdin-close)", async () => {
    const { spawn } = await import("node:child_process");
    const dir = mkdtempSync(join(tmpdir(), "casepilot-serve-exit-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const child = spawn(join(REPO_ROOT, "node_modules", ".bin", "tsx"), [join(REPO_ROOT, "src", "cli.ts"), "serve", "--exit-on-stdin-close"], { env: { ...process.env, CASEPILOT_DATA_DIR: dir, CASEPILOT_SALESFORCE: "fixture" }, stdio: ["pipe", "pipe", "pipe"] });
    cleanups.push(() => { child.kill(); });
    await new Promise<void>((resolve, reject) => { child.stdout!.once("data", () => resolve()); child.once("error", reject); });
    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    child.stdin!.end();
    expect(await Promise.race([exited, new Promise((r) => setTimeout(() => r("still running"), 8000))])).not.toBe("still running");
  }, 20000);
});
