import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../src/mcp/server.js";
import { freshOrg } from "./helpers.js";

async function connect() {
  const o = freshOrg();
  const server = buildServer({ sf: o.sf, store: o.store });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientT);
  return { ...o, client, close: async () => { await client.close(); await server.close(); o.cleanup(); } };
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content.find((b) => b.type === "text")?.text ?? "";
}

describe("CasePilot MCP server", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => { for (const f of closers.splice(0)) await f(); });

  it("exposes read tools and propose tools, and no approve tool", async () => {
    const s = await connect();
    closers.push(s.close);
    const tools = (await s.client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(["get_account", "get_audit_log", "get_case", "get_contact", "list_open_cases", "list_proposals", "propose_case_close", "propose_case_comment", "propose_case_update", "search_knowledge"]);
    expect(tools.some((t) => /approve|apply/.test(t))).toBe(false);
  });

  it("reads a case and the account behind it", async () => {
    const s = await connect();
    closers.push(s.close);
    const c = JSON.parse(textOf(await s.client.callTool({ name: "get_case", arguments: { case_number: "00001040" } })));
    expect(c.Subject).toMatch(/entire fleet offline/);
    const a = JSON.parse(textOf(await s.client.callTool({ name: "get_account", arguments: { account_id: c.AccountId } })));
    expect(a.account.Name).toBe("Harbor Line Logistics");
    expect(a.cases.length).toBeGreaterThan(1);
  });

  it("files a proposal instead of writing, and refuses a forbidden one with the rules", async () => {
    const s = await connect();
    closers.push(s.close);
    const c = (await s.sf.getCaseByNumber("00001003"))!;
    const ok = JSON.parse(textOf(await s.client.callTool({ name: "propose_case_comment", arguments: { case_id: c.Id, body: "Please check the LED.", rationale: "KB-002 step 1", evidence: ["KB-002"] } })));
    expect(ok.filed).toBe(true);
    expect(s.sf.writes).toHaveLength(0);
    expect(s.store.get(ok.proposal_id)?.status).toBe("pending");

    const bad = await s.client.callTool({ name: "propose_case_comment", arguments: { case_id: c.Id, body: "We will refund you.", rationale: "x" } });
    expect(bad.isError).toBe(true);
    expect(JSON.parse(textOf(bad)).refused_by.map((v: { rule: string }) => v.rule)).toContain("comment_forbidden_phrase");

    const closed = (await s.sf.getCaseByNumber("00001021"))!;
    const bad2 = await s.client.callTool({ name: "propose_case_update", arguments: { case_id: closed.Id, fields: { Status: "Working" }, rationale: "reopen" } });
    expect(JSON.parse(textOf(bad2)).refused_by.map((v: { rule: string }) => v.rule)).toContain("case_closed");

    const list = JSON.parse(textOf(await s.client.callTool({ name: "list_proposals", arguments: {} })));
    expect(list).toHaveLength(1);
    const audit = JSON.parse(textOf(await s.client.callTool({ name: "get_audit_log", arguments: { case_id: c.Id } })));
    expect(audit.map((e: { event: string }) => e.event)).toEqual(["write_proposed", "write_refused"]);
  });

  it("keeps a case id with path parts inside the audit folder, for reads and for refused writes", async () => {
    const s = await connect();
    closers.push(s.close);
    const outside = join(s.dir, "outside.jsonl");
    writeFileSync(outside, JSON.stringify({ secret: "not an audit entry" }) + "\n");

    const read = JSON.parse(textOf(await s.client.callTool({ name: "get_audit_log", arguments: { case_id: "../outside" } })));
    expect(read).toEqual([]);

    const bad = await s.client.callTool({ name: "propose_case_comment", arguments: { case_id: "../outside", body: "Please check the LED.", rationale: "x" } });
    expect(JSON.parse(textOf(bad)).refused_by.map((v: { rule: string }) => v.rule)).toEqual(["case_not_found"]);
    expect(readFileSync(outside, "utf8").trim().split("\n")).toHaveLength(1);
    expect(readdirSync(join(s.dir, "audit"))).toEqual(["_unknown.jsonl"]);
    expect(readFileSync(join(s.dir, "audit", "_unknown.jsonl"), "utf8")).toContain("write_refused");
  });

  it("searches knowledge by meaning of the words, not by exact title", async () => {
    const s = await connect();
    closers.push(s.close);
    const hits = JSON.parse(textOf(await s.client.callTool({ name: "search_knowledge", arguments: { query: "device blinking amber offline", limit: 2 } })));
    expect(hits[0].ArticleNumber).toBe("KB-002");
  });
});
