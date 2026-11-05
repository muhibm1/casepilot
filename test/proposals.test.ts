import { afterEach, describe, expect, it } from "vitest";
import { freshOrg } from "./helpers.js";

describe("ProposalStore", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => cleanups.splice(0).forEach((f) => f()));

  it("files a clean write as pending and writes nothing to the org", async () => {
    const o = freshOrg();
    cleanups.push(o.cleanup);
    const c = (await o.sf.getCaseByNumber("00001003"))!;
    const res = await o.store.propose({ kind: "comment", caseId: c.Id, body: "Please check the LED colour.", isPublic: true }, "reply", ["KB-002"]);
    expect(res.violations).toEqual([]);
    expect(res.proposal?.status).toBe("pending");
    expect(o.sf.writes).toHaveLength(0);
    expect(o.store.readAudit(c.Id).map((e) => e.event)).toEqual(["write_proposed"]);
  });

  it("refuses a bad write, audits the refusal and files nothing", async () => {
    const o = freshOrg();
    cleanups.push(o.cleanup);
    const c = (await o.sf.getCaseByNumber("00001021"))!;
    const res = await o.store.propose({ kind: "update", caseId: c.Id, fields: { Status: "Working" } }, "reopen", []);
    expect(res.proposal).toBeUndefined();
    expect(res.violations.map((v) => v.rule)).toContain("case_closed");
    expect(o.store.all()).toHaveLength(0);
    expect(o.store.readAudit(c.Id)[0]?.event).toBe("write_refused");
  });

  it("applies exactly once on approval, and a second approval is a no-op", async () => {
    const o = freshOrg();
    cleanups.push(o.cleanup);
    const c = (await o.sf.getCaseByNumber("00001003"))!;
    const { proposal } = await o.store.propose({ kind: "update", caseId: c.Id, fields: { Priority: "High" } }, "bump", []);
    const applied = await o.store.approve(proposal!.id, "dana");
    expect(applied.status).toBe("applied");
    expect(applied.decidedBy).toBe("dana");
    expect((await o.sf.getCaseById(c.Id))!.Priority).toBe("High");
    const again = await o.store.approve(proposal!.id, "dana");
    expect(again.status).toBe("applied");
    expect(o.sf.writes).toHaveLength(1);
    expect(o.store.readAudit(c.Id).map((e) => e.event)).toEqual(["write_proposed", "approved", "applied", "approve_ignored_already_applied"]);
  });

  it("deduplicates the same write proposed twice", async () => {
    const o = freshOrg();
    cleanups.push(o.cleanup);
    const c = (await o.sf.getCaseByNumber("00001003"))!;
    const a = await o.store.propose({ kind: "comment", caseId: c.Id, body: "Same text", isPublic: true }, "r", []);
    const b = await o.store.propose({ kind: "comment", caseId: c.Id, body: "Same text", isPublic: true }, "r", []);
    expect(b.proposal?.id).toBe(a.proposal?.id);
    expect(o.store.all()).toHaveLength(1);
  });

  it("re-checks the policy at approval time against the live case", async () => {
    const o = freshOrg();
    cleanups.push(o.cleanup);
    const c = (await o.sf.getCaseByNumber("00001003"))!;
    const { proposal } = await o.store.propose({ kind: "comment", caseId: c.Id, body: "Checking now.", isPublic: true }, "r", []);
    await o.sf.closeCase(c.Id, "Resolved");
    o.sf.writes.length = 0;
    const p = await o.store.approve(proposal!.id, "dana");
    expect(p.status).toBe("failed");
    expect(p.error).toMatch(/case_closed/);
    expect(o.sf.writes).toHaveLength(0);
  });

  it("rejects, and refuses to approve or re-reject a decided proposal", async () => {
    const o = freshOrg();
    cleanups.push(o.cleanup);
    const c = (await o.sf.getCaseByNumber("00001003"))!;
    const { proposal } = await o.store.propose({ kind: "comment", caseId: c.Id, body: "x", isPublic: true }, "r", []);
    const p = await o.store.reject(proposal!.id, "dana", "wrong tone");
    expect(p.status).toBe("rejected");
    await expect(o.store.approve(proposal!.id, "dana")).rejects.toThrow(/rejected/);
    await expect(o.store.reject(proposal!.id, "dana")).rejects.toThrow(/rejected/);
    expect(o.sf.writes).toHaveLength(0);
  });

  it("closing applies the status change and a note through the client", async () => {
    const o = freshOrg();
    cleanups.push(o.cleanup);
    const c = (await o.sf.getCaseByNumber("00001012"))!;
    const { proposal } = await o.store.propose({ kind: "close", caseId: c.Id, reason: "Spam", note: "Unsolicited marketing." }, "spam", []);
    const p = await o.store.approve(proposal!.id, "dana");
    expect(p.status).toBe("applied");
    const after = (await o.sf.getCaseById(c.Id))!;
    expect(after.IsClosed).toBe(true);
    expect(after.History.at(-1)?.Body).toBe("Unsolicited marketing.");
  });
});
