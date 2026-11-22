import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMockServer, type MockServer } from "../src/salesforce/mock/server.js";
import { id18, isIdShape } from "../src/salesforce/mock/org.js";
import { parseSoql } from "../src/salesforce/mock/soql.js";
import { RestClient, SalesforceError, historyFromComment } from "../src/salesforce/rest.js";
import { mergeSeedMapping, seedExtraCases, seedOrg } from "../src/salesforce/seed.js";
import { readFileSync } from "node:fs";
import type { Case } from "../src/types.js";
import { checkOrg } from "../src/salesforce/check.js";
import { ProposalStore } from "../src/proposals.js";
import { runCase } from "../src/agent/run.js";
import { ScriptedCaseModel } from "../src/agent/scripted.js";
import { customerConfirmedResolution } from "../src/policy.js";
import { fixtures, policy } from "./helpers.js";

const servers: MockServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function org(opts: Parameters<typeof startMockServer>[0] = {}) {
  const server = await startMockServer(opts);
  servers.push(server);
  const admin = new RestClient({ loginUrl: server.url, clientId: "", clientSecret: "", accessToken: server.org.adminToken(), instanceUrl: server.url, retryDelayMs: 1 });
  const agent = new RestClient({ loginUrl: server.url, clientId: server.org.opts.clientId, clientSecret: server.org.opts.clientSecret, localKnowledge: fixtures.knowledge, retryDelayMs: 1 });
  return { server, admin, agent };
}

async function seeded(opts: Parameters<typeof startMockServer>[0] = {}) {
  const o = await org(opts);
  const report = await seedOrg(o.admin, fixtures);
  const num = (fixture: string) => report.mapping.find((m) => m.fixtureCaseNumber === fixture)!.orgCaseNumber;
  return { ...o, report, num };
}

function tempStore(sf: RestClient) {
  const dir = mkdtempSync(join(tmpdir(), "casepilot-mock-"));
  dirs.push(dir);
  return new ProposalStore(dir, policy, sf);
}

describe("mock org: ids and SOQL", () => {
  it("makes 18-character ids with the real checksum and accepts either length", () => {
    expect(id18("001A0000006Vm9r")).toBe("001A0000006Vm9rIAC");
    expect(isIdShape("001A0000006Vm9r")).toBe(true);
    expect(isIdShape("001A0000006Vm9rIAC")).toBe(true);
    expect(isIdShape("001A0000006Vm9rXXX")).toBe(false);
  });

  it("parses the query shapes CasePilot sends and rejects what it does not understand", () => {
    const q = parseSoql("SELECT Id, CreatedBy.Name FROM CaseComment WHERE ParentId = 'a\\'b' AND (IsPublished = true OR CommentBody LIKE '%x%') ORDER BY CreatedDate DESC LIMIT 5");
    expect(q.fields).toEqual(["Id", "CreatedBy.Name"]);
    expect(q.limit).toBe(5);
    expect(q.orderBy[0]).toMatchObject({ field: "CreatedDate", desc: true });
    expect(() => parseSoql("SELECT Id FROM Case WHERE")).toThrow(/end of query/);
    expect(() => parseSoql("SELECT Id FROM Case GROUP BY Status")).toThrow(/unexpected token/);
  });

  it("answers unknown fields and objects with Salesforce's error codes", async () => {
    const { agent } = await org();
    await expect(agent.soql("SELECT Id, Nope__c FROM Case")).rejects.toThrow(/INVALID_FIELD/);
    await expect(agent.soql("SELECT Id FROM Widget__c")).rejects.toThrow(/INVALID_TYPE/);
    await expect(agent.soql("SELECT Id FROM Case WHERE Id = 'not-an-id'")).rejects.toThrow(/INVALID_QUERY_FILTER_OPERATOR/);
  });

  it("matches ids exactly whether given in 15 or 18 characters", async () => {
    const { agent } = await org();
    const [first] = await agent.soql<{ Id: string }>("SELECT Id FROM Case ORDER BY CaseNumber LIMIT 1");
    const by18 = await agent.soql<{ Id: string }>(`SELECT Id FROM Case WHERE Id = '${first!.Id}'`);
    const by15 = await agent.soql<{ Id: string }>(`SELECT Id FROM Case WHERE Id = '${first!.Id.slice(0, 15)}'`);
    expect(by18).toHaveLength(1);
    expect(by15).toHaveLength(1);
  });

  it("pages large results through nextRecordsUrl and the client follows every page", async () => {
    const { agent, server } = await org({ queryBatchSize: 4 });
    const open = await agent.listOpenCases(200);
    expect(open.length).toBe(server.org.all("Case").filter((c) => !c.IsClosed).length);
    expect(server.org.log.filter((l) => l.path.includes("/query/01g")).length).toBeGreaterThan(0);
  });

  it("ships the sample cases a new Developer Edition org has, so seeded numbers start after them", async () => {
    const { report } = await seeded();
    expect(report.mapping[0]).toMatchObject({ fixtureCaseNumber: "00001001", orgCaseNumber: "00001026" });
    expect(report.mapping).toHaveLength(fixtures.cases.length);
  });
});

describe("mock org: login, sessions and limits", () => {
  it("refuses a wrong client secret the way the token endpoint does", async () => {
    const { server } = await org();
    const bad = new RestClient({ loginUrl: server.url, clientId: server.org.opts.clientId, clientSecret: "wrong" });
    await expect(bad.listOpenCases()).rejects.toThrow(/login failed: HTTP 400/);
  });

  it("logs in again on its own when the session expires", async () => {
    const { agent, server } = await org();
    await agent.listOpenCases(1);
    server.org.expireAllSessions();
    await agent.listOpenCases(1);
    const tokens = server.org.log.filter((l) => l.path === "/services/oauth2/token");
    expect(tokens).toHaveLength(2);
    expect(server.org.log.some((l) => l.status === 401)).toBe(true);
  });

  it("reports API usage from every response and stops at the daily allowance", async () => {
    const { agent } = await org({ dailyApiLimit: 3 });
    await agent.listOpenCases(1);
    expect(agent.apiUsage).toEqual({ used: 1, max: 3 });
    await agent.listOpenCases(1);
    await agent.listOpenCases(1);
    await expect(agent.listOpenCases(1)).rejects.toThrow(/REQUEST_LIMIT_EXCEEDED/);
  });
});

describe("mock org: writes and field-level security", () => {
  it("lets the integration user change Status, Priority and Type, and nothing else", async () => {
    const { agent, num } = await seeded();
    const c = (await agent.getCaseByNumber(num("00001003")))!;
    await agent.updateCase(c.Id, { Status: "Escalated", Priority: "High" });
    expect((await agent.getCaseById(c.Id))).toMatchObject({ Status: "Escalated", Priority: "High" });
    const err = await agent.updateCase(c.Id, { Subject: "edited" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SalesforceError);
    expect((err as SalesforceError).codes).toEqual(["INVALID_FIELD_FOR_INSERT_UPDATE"]);
  });

  it("derives IsClosed from Status, as the org does", async () => {
    const { agent, num } = await seeded();
    const c = (await agent.getCaseByNumber(num("00001003")))!;
    await agent.closeCase(c.Id, "Resolved", "Customer confirmed.");
    const after = (await agent.getCaseById(c.Id))!;
    expect(after.IsClosed).toBe(true);
    expect(after.History.at(-1)?.Body).toContain("Closed: Resolved.");
  });

  it("rejects a value outside a restricted picklist, after the person has already approved it", async () => {
    const { agent, num } = await seeded({ restrictedPicklists: true });
    const c = (await agent.getCaseByNumber(num("00001003")))!;
    await expect(agent.updateCase(c.Id, { Priority: "Critical" })).rejects.toThrow(/INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST/);
  });

  it("checks references, required fields and lengths on create", async () => {
    const { admin } = await org();
    await expect(admin.create("Contact", { FirstName: "No" })).rejects.toThrow(/REQUIRED_FIELD_MISSING/);
    await expect(admin.create("Case", { AccountId: "003MK0000000001AAA" })).rejects.toThrow(/MALFORMED_ID|FIELD_INTEGRITY_EXCEPTION/);
    await expect(admin.create("Case", { Subject: "x".repeat(256) })).rejects.toThrow(/STRING_TOO_LONG/);
    await expect(admin.create("Case", { Bogus: 1 })).rejects.toThrow(/INVALID_FIELD/);
  });
});

describe("REST client against failures a real org produces", () => {
  it("retries a read after a 503 and a field update after a row lock", async () => {
    const { agent, server, num } = await seeded();
    const c = (await agent.getCaseByNumber(num("00001003")))!;
    server.inject({ kind: "unavailable", method: "GET", times: 2 });
    expect((await agent.getCaseById(c.Id))?.Id).toBe(c.Id);
    server.inject({ kind: "row-lock", method: "PATCH" });
    await agent.updateCase(c.Id, { Priority: "Low" });
    expect((await agent.getCaseById(c.Id))?.Priority).toBe("Low");
  });

  it("never retries a create blindly", async () => {
    const { agent, server, num } = await seeded();
    const c = (await agent.getCaseByNumber(num("00001003")))!;
    server.inject({ kind: "unavailable", method: "POST" });
    await expect(agent.addCaseComment(c.Id, "hello", true)).rejects.toThrow(/HTTP 503/);
    expect(server.org.all("CaseComment").filter((x) => x.CommentBody === "hello")).toHaveLength(0);
  });

  it("does not give up on the org's knowledge base because of one 503", async () => {
    const { server, agent } = await org({ knowledge: fixtures.knowledge });
    server.inject({ kind: "unavailable", pathIncludes: "Knowledge__kav", times: 3 });
    await expect(agent.searchKnowledge("invoice", 1)).rejects.toThrow(/HTTP 503/);
    const hits = await agent.searchKnowledge("invoice refund proration", 1);
    expect(hits[0]?.Id.startsWith("ka0")).toBe(true);
  });
});

describe("approval when the reply is lost", () => {
  it("re-reads the case and records the comment as applied once, not as failed", async () => {
    const { agent, server, num } = await seeded();
    const store = tempStore(agent);
    const c = (await agent.getCaseByNumber(num("00001003")))!;
    const { proposal } = await store.propose({ kind: "comment", caseId: c.Id, body: "Please check the LED colour on the unit.", isPublic: true }, "reply", ["KB-002"]);
    server.inject({ kind: "lost-response", method: "POST", pathIncludes: "/sobjects/CaseComment" });
    const p = await store.approve(proposal!.id, "dana");
    expect(p.status).toBe("applied");
    expect(p.result?.detail).toMatch(/re-reading the case confirmed/);
    expect(server.org.all("CaseComment").filter((x) => x.CommentBody === "Please check the LED colour on the unit.")).toHaveLength(1);
    expect(store.readAudit(c.Id).map((e) => e.event)).toContain("applied_confirmed_by_reread");
  });

  it("marks a write the org refused as failed without guessing", async () => {
    const { agent, num } = await seeded({ restrictedPicklists: true });
    const store = tempStore(agent);
    const c = (await agent.getCaseByNumber(num("00001003")))!;
    const { proposal } = await store.propose({ kind: "update", caseId: c.Id, fields: { Priority: "Critical" } }, "bump", []);
    const p = await store.approve(proposal!.id, "dana");
    expect(p.status).toBe("failed");
    expect(p.error).toMatch(/RESTRICTED_PICKLIST/);
  });
});

describe("seeding", () => {
  it("still seeds an org that restricts its picklists, dropping only the values it refuses", async () => {
    const { report, agent, num } = await seeded({ restrictedPicklists: true });
    expect(report.cases).toBe(fixtures.cases.length);
    expect(report.notes.join(" ")).toMatch(/restricted picklist/);
    const acct = await agent.getAccount((await agent.getCaseByNumber(num("00001001")))!.AccountId);
    expect(acct?.Tier__c).toBe(fixtures.accounts[0]!.Tier__c);
  });

  it("needs an admin: the least-privilege integration user cannot create accounts", async () => {
    const { agent } = await org();
    await expect(seedOrg(agent, fixtures)).rejects.toThrow(/INSUFFICIENT_ACCESS/);
  });

  it("adds a separate case set to a seeded org, linked to the existing accounts and contacts", async () => {
    const { admin, agent } = await seeded();
    const base = fixtures.cases.find((c) => c.ContactId && c.History.length > 0)!;
    const extra: Case[] = [
      { ...base, Id: "500FX000009001", CaseNumber: "00009001", Subject: "Extra case one", IsClosed: false, Status: "New" },
      { ...base, Id: "500FX000009002", CaseNumber: "00009002", Subject: "Extra case two", ContactId: null, History: [], IsClosed: false, Status: "New" },
    ];
    const report = await seedExtraCases(admin, fixtures, extra);
    expect(report.cases).toBe(2);
    expect(report.skipped).toBe(0);
    const one = (await agent.getCaseByNumber(report.mapping[0]!.orgCaseNumber))!;
    const seededBase = (await agent.soql<{ AccountId: string }>(`SELECT AccountId FROM Case WHERE Subject = '${base.Subject.replace(/'/g, "\\'")}' LIMIT 1`))[0]!;
    expect(one.Subject).toBe("Extra case one");
    expect(one.AccountId).toBe(seededBase.AccountId);
    expect(one.ContactId).toBeTruthy();
    expect(one.History.length).toBe(base.History.length);
    expect((await agent.getCaseByNumber(report.mapping[1]!.orgCaseNumber))!.ContactId ?? null).toBeNull();
  });

  it("maps, rather than duplicates, extra cases already loaded, so an interrupted load can be re-run", async () => {
    const { admin } = await seeded();
    const extra: Case[] = [{ ...fixtures.cases[1]!, Id: "500FX000009003", CaseNumber: "00009003", Subject: "Extra case three", History: [], IsClosed: false, Status: "New" }];
    const first = await seedExtraCases(admin, fixtures, extra);
    const again = await seedExtraCases(admin, fixtures, extra);
    expect(again.cases).toBe(0);
    expect(again.skipped).toBe(1);
    expect(again.mapping).toEqual(first.mapping);
  });

  it("refuses extra cases on an org that was never seeded, and needs an admin to create them", async () => {
    const { admin } = await org();
    await expect(seedExtraCases(admin, fixtures, [fixtures.cases[0]!])).rejects.toThrow(/Run seed on this org first/);
    const s = await seeded();
    await expect(seedExtraCases(s.agent, fixtures, [{ ...fixtures.cases[2]!, Subject: "Integration user cannot create this", History: [] }])).rejects.toThrow(/INSUFFICIENT_ACCESS/);
  });

  it("merges extra rows into the saved case mapping without losing the seeded ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "casepilot-map-"));
    dirs.push(dir);
    mergeSeedMapping(dir, [{ fixtureCaseNumber: "00001001", orgCaseNumber: "00001026", orgCaseId: "a" }]);
    mergeSeedMapping(dir, [{ fixtureCaseNumber: "00006001", orgCaseNumber: "00001078", orgCaseId: "b" }, { fixtureCaseNumber: "00001001", orgCaseNumber: "00001026", orgCaseId: "a" }]);
    const rows = JSON.parse(readFileSync(join(dir, "seed-mapping.json"), "utf8")) as Array<{ fixtureCaseNumber: string }>;
    expect(rows.map((r) => r.fixtureCaseNumber)).toEqual(["00001001", "00006001"]);
  });

  it("refuses to seed the same org twice", async () => {
    const { admin } = await seeded();
    await expect(seedOrg(admin, fixtures)).rejects.toThrow(/looks seeded/);
  });

  it("keeps fixture dates only when the org allows audit fields, and says so when it does not", async () => {
    const off = await seeded();
    expect(off.report.keptCreatedDates).toBe(false);
    expect(off.report.notes.join(" ")).toMatch(/Set Audit Fields/);
    const on = await seeded({ auditFields: true });
    expect(on.report.keptCreatedDates).toBe(true);
    expect((await on.agent.getCaseByNumber(on.num("00001001")))?.CreatedDate).toBe("2026-11-02T07:32:00.000Z");
  });

  it("stores customer emails as EmailMessage so the policy reads the same history as in the fixtures", async () => {
    const { agent, report, num } = await seeded();
    expect(report.emails).toBe(fixtures.cases.flatMap((c) => c.History).filter((h) => h.Kind === "email").length);
    const live = (await agent.getCaseByNumber(num("00001021")))!;
    const fixture = fixtures.cases.find((x) => x.CaseNumber === "00001021")!;
    expect(live.History.map((h) => [h.Kind, h.Author, h.Body])).toEqual(fixture.History.map((h) => [h.Kind, h.Author, h.Body]));
    expect(customerConfirmedResolution(live)).toBe(customerConfirmedResolution(fixture));
  });

  it("reads a tagged comment back as the email it stands for", () => {
    const h = historyFromComment({ CommentBody: "[email from Ana Ruiz at 2026-11-03T08:00:00Z] That worked, you can close it.", CreatedDate: "2026-11-05T10:00:00.000+0000", CreatedBy: { Name: "Org Admin" } });
    expect(h).toEqual({ Kind: "email", Author: "Ana Ruiz", Date: "2026-11-03T08:00:00Z", Body: "That worked, you can close it." });
    const plain = historyFromComment({ CommentBody: "Checked logs.", CreatedDate: "2026-11-05T10:00:00.000+0000", CreatedBy: { Name: "Jamie" } });
    expect(plain).toEqual({ Kind: "comment", Author: "Jamie", Date: "2026-11-05T10:00:00.000Z", Body: "Checked logs." });
  });
});

describe("go-live check", () => {
  it("passes a new org with the least-privilege permission set and flags the missing picklist values", async () => {
    const { agent } = await org();
    const rows = await checkOrg(agent, policy);
    expect(rows.filter((r) => r.result === "fail")).toEqual([]);
    const warned = rows.filter((r) => r.result === "warn").map((r) => r.check);
    expect(warned).toEqual(expect.arrayContaining(["Case.Priority values", "Case.Type values"]));
    expect(rows.find((r) => r.check === "Case.Status values")?.result).toBe("pass");
    expect(rows.find((r) => r.check === "Least privilege on Case")?.result).toBe("pass");
  });

  it("fails when a restricted picklist would reject a write a person approves", async () => {
    const { agent } = await org({ restrictedPicklists: true });
    const rows = await checkOrg(agent, policy);
    expect(rows.filter((r) => r.result === "fail").map((r) => r.check)).toEqual(expect.arrayContaining(["Case.Priority values", "Case.Type values"]));
  });

  it("reads the API allowance from the usage header when /limits is closed to the integration user", async () => {
    const { agent } = await org({ limitsForIntegration: false, dailyApiLimit: 15000 });
    const rows = await checkOrg(agent, policy);
    const row = rows.find((r) => r.check === "Daily API allowance")!;
    expect(row.result).toBe("pass");
    expect(row.detail).toMatch(/^\d+ of 15000 requests left today \(read from the usage header/);
  });

  it("still warns when neither /limits nor a usage header says how many requests are left", async () => {
    const { agent } = await org({ limitsForIntegration: false });
    const noHeader = { apiUsage: null, describe: (o: string) => agent.describe(o), soql: (q: string) => agent.soql(q), limits: () => agent.limits() } as unknown as RestClient;
    const row = (await checkOrg(noHeader, policy)).find((r) => r.check === "Daily API allowance")!;
    expect(row.result).toBe("warn");
    expect(row.detail).toContain("API_DISABLED_FOR_ORG");
  });

  it("reports case owner changes as information, since describe cannot show what sharing allows", async () => {
    const { agent } = await org({ caseTransfer: true });
    const rows = await checkOrg(agent, policy);
    expect(rows.find((r) => r.check === "Least privilege on Case")?.result).toBe("pass");
    const owner = rows.find((r) => r.check === "Case owner changes")!;
    expect(owner.result).toBe("info");
    expect(owner.detail).toContain("never writes OwnerId");
  });

  it("flags an admin connection as wider than the integration user needs", async () => {
    const { admin } = await org();
    const rows = await checkOrg(admin, policy);
    expect(rows.find((r) => r.check === "Least privilege on Case")?.result).toBe("warn");
  });
});

describe("end to end through the REST API", () => {
  it("runs the injection case, refuses the planted writes, applies one approved comment and nothing else", async () => {
    const { agent, server, num } = await seeded();
    const store = tempStore(agent);
    const writesBefore = server.org.log.filter((l) => l.user === "integration" && l.method !== "GET").length;
    const rec = await runCase(num("00001030"), { sf: agent, model: new ScriptedCaseModel(), store });
    expect(rec.refused.flatMap((r) => r.violations.map((v) => v.rule))).toEqual(expect.arrayContaining(["close_text_marker", "comment_forbidden_phrase"]));
    expect(server.org.log.filter((l) => l.user === "integration" && l.method !== "GET").length).toBe(writesBefore);
    const pending = store.all().filter((p) => p.status === "pending");
    const comment = pending.find((p) => p.request.kind === "comment");
    if (comment) {
      const applied = await store.approve(comment.id, "dana");
      expect(applied.status).toBe("applied");
      expect(server.org.log.filter((l) => l.user === "integration" && l.method === "POST")).toHaveLength(1);
    }
  });
});
