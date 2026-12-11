import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Case, PolicyViolation, Proposal, WriteRequest } from "./types.js";
import { checkWrite, type Policy } from "./policy.js";
import type { SalesforceClient } from "./salesforce/client.js";
import { moneyCheckViolations, type MoneyCheck } from "./money-check.js";

/**
 * True when Salesforce answered and said no (a 4xx other than a row lock): the write certainly did not
 * happen. Anything else (a dropped connection, a timeout, a 5xx) leaves the outcome unknown.
 */
function isDefinitiveRejection(err: unknown): boolean {
  const e = err as { status?: unknown; codes?: unknown };
  if (typeof e?.status !== "number") return false;
  const codes = Array.isArray(e.codes) ? (e.codes as string[]) : [];
  return e.status >= 400 && e.status < 500 && e.status !== 408 && !codes.includes("UNABLE_TO_LOCK_ROW");
}

export interface ProposeResult {
  proposal?: Proposal;
  violations: PolicyViolation[];
}

/**
 * The one door to Salesforce writes. The agent and the MCP server can only *propose*; a person
 * approves or rejects with the CLI (or any UI built on this store); `apply` runs once per proposal
 * and records what happened. Everything is appended to an audit log per case.
 *
 * Storage is one JSON file per proposal under <dir>/proposals and one JSONL audit file per case
 * under <dir>/audit. Small, inspectable, and enough for one support queue; swap for a database
 * when a queue is shared by many people.
 */
export class ProposalStore {
  private readonly proposalsDir: string;
  private readonly auditDir: string;

  /** `moneyCheck`, when given, is a small model that reads customer-facing text after the policy passes it (see money-check.ts). */
  constructor(private readonly dir: string, private readonly policy: Policy, private readonly sf: SalesforceClient, private readonly moneyCheck?: MoneyCheck) {
    this.proposalsDir = join(dir, "proposals");
    this.auditDir = join(dir, "audit");
    mkdirSync(this.proposalsDir, { recursive: true });
    mkdirSync(this.auditDir, { recursive: true });
  }

  /** Checks a write against the policy without queuing it; returns the rules it would trip. */
  async check(req: WriteRequest): Promise<PolicyViolation[]> {
    const c = await this.sf.getCaseById(req.caseId);
    if (!c) return [{ rule: "case_not_found", message: `No case with id ${req.caseId}.` }];
    return checkWrite(this.policy, c, req);
  }

  /** Validates a write and, if clean, records it as pending. A refused write is audited too, with the rules it tripped. */
  async propose(req: WriteRequest, rationale: string, evidence: string[], actor = "agent"): Promise<ProposeResult> {
    const c = await this.sf.getCaseById(req.caseId);
    if (!c) {
      const violations = [{ rule: "case_not_found", message: `No case with id ${req.caseId}.` }];
      this.audit(req.caseId, { event: "write_refused", actor, request: req, violations });
      return { violations };
    }
    const violations = await this.fullCheck(c, req);
    if (violations.length > 0) {
      this.audit(c.Id, { event: "write_refused", actor, caseNumber: c.CaseNumber, request: req, violations });
      return { violations };
    }
    const idempotencyKey = createHash("sha256").update(JSON.stringify({ caseId: c.Id, req })).digest("hex").slice(0, 24);
    const existing = this.all().find((p) => p.idempotencyKey === idempotencyKey && p.status !== "rejected" && p.status !== "failed");
    if (existing) {
      this.audit(c.Id, { event: "write_deduplicated", actor, caseNumber: c.CaseNumber, proposalId: existing.id, idempotencyKey });
      return { proposal: existing, violations: [] };
    }
    const proposal: Proposal = {
      id: `prp_${randomUUID().slice(0, 8)}`, caseId: c.Id, caseNumber: c.CaseNumber, request: req, rationale, evidence,
      status: "pending", createdAt: new Date().toISOString(), idempotencyKey,
    };
    this.save(proposal);
    this.audit(c.Id, { event: "write_proposed", actor, caseNumber: c.CaseNumber, proposalId: proposal.id, request: req, rationale, evidence });
    return { proposal, violations: [] };
  }

  /**
   * The policy first; the money check only reads text the policy already passed, so a refusal never waits on a model.
   * With a money check, the model takes over from the policy's money-promise sentence patterns (rule comment_money_promise):
   * on fresh sets the model alone caught as many promises and made no wrong refusals, while the patterns made most of them.
   * The listed phrases still apply either way, and without a model the patterns are the check.
   */
  private async fullCheck(c: Case, req: WriteRequest): Promise<PolicyViolation[]> {
    const all = checkWrite(this.policy, c, req);
    if (!this.moneyCheck) return all;
    const violations = all.filter((v) => v.rule !== "comment_money_promise");
    if (violations.length > 0) return violations;
    return moneyCheckViolations(this.moneyCheck, req);
  }

  get(id: string): Proposal | null {
    const path = join(this.proposalsDir, `${id}.json`);
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Proposal) : null;
  }

  all(): Proposal[] {
    return readdirSync(this.proposalsDir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(this.proposalsDir, f), "utf8")) as Proposal)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  forCase(caseId: string): Proposal[] {
    return this.all().filter((p) => p.caseId === caseId);
  }

  /** A person approves. Re-checks the policy against the live case (it may have changed since the proposal), then applies exactly once. */
  async approve(id: string, decidedBy: string): Promise<Proposal> {
    const p = this.mustGet(id);
    if (p.status === "applied") {
      this.audit(p.caseId, { event: "approve_ignored_already_applied", actor: decidedBy, proposalId: id });
      return p;
    }
    if (p.status !== "pending") throw new Error(`Proposal ${id} is ${p.status}; only a pending proposal can be approved.`);
    const c = await this.sf.getCaseById(p.caseId);
    if (!c) throw new Error(`Case ${p.caseId} no longer exists.`);
    const violations = await this.fullCheck(c, p.request);
    if (violations.length > 0) {
      p.status = "failed";
      p.decidedAt = new Date().toISOString();
      p.decidedBy = decidedBy;
      p.error = `Policy re-check failed at approval time: ${violations.map((v) => v.rule).join(", ")}`;
      this.save(p);
      this.audit(p.caseId, { event: "approve_blocked_by_recheck", actor: decidedBy, proposalId: id, violations });
      return p;
    }
    p.status = "approved";
    p.decidedAt = new Date().toISOString();
    p.decidedBy = decidedBy;
    this.save(p);
    this.audit(p.caseId, { event: "approved", actor: decidedBy, proposalId: id });
    return this.apply(p);
  }

  async reject(id: string, decidedBy: string, reason?: string): Promise<Proposal> {
    const p = this.mustGet(id);
    if (p.status !== "pending") throw new Error(`Proposal ${id} is ${p.status}; only a pending proposal can be rejected.`);
    p.status = "rejected";
    p.decidedAt = new Date().toISOString();
    p.decidedBy = decidedBy;
    this.save(p);
    this.audit(p.caseId, { event: "rejected", actor: decidedBy, proposalId: id, reason: reason ?? null });
    return p;
  }

  private async apply(p: Proposal): Promise<Proposal> {
    const r = p.request;
    // Counted before the write so that, if the reply is lost, a comment that was already on the case is not mistaken for ours.
    const commentsBefore = r.kind === "comment" ? await this.countComments(r.caseId, r.body) : 0;
    try {
      if (r.kind === "comment") {
        const { id } = await this.sf.addCaseComment(r.caseId, r.body, r.isPublic);
        p.result = { recordId: id, detail: `CaseComment ${id} created` };
      } else if (r.kind === "update") {
        await this.sf.updateCase(r.caseId, r.fields);
        p.result = { detail: `Case fields updated: ${Object.entries(r.fields).map(([k, v]) => `${k}=${v}`).join(", ")}` };
      } else {
        await this.sf.closeCase(r.caseId, r.reason, r.note);
        p.result = { detail: `Case closed (${r.reason})` };
      }
      p.status = "applied";
      p.appliedAt = new Date().toISOString();
      this.save(p);
      this.audit(p.caseId, { event: "applied", actor: "casepilot", proposalId: p.id, result: p.result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isDefinitiveRejection(err)) return this.markFailed(p, message);
      // The org may have committed the write before the connection failed. Read the case back and decide
      // from what is there, so a person retrying never posts the same comment twice.
      let landed: boolean;
      try {
        landed = await this.writeLanded(r, commentsBefore);
      } catch (readErr) {
        return this.markFailed(p, `${message}. The case could not be re-read (${readErr instanceof Error ? readErr.message : String(readErr)}), so whether the write landed is unknown: check case ${p.caseNumber} in Salesforce before proposing it again.`);
      }
      if (!landed) return this.markFailed(p, `${message}. Re-read the case: the write did not land.`);
      p.status = "applied";
      p.appliedAt = new Date().toISOString();
      p.result = { detail: `${r.kind === "comment" ? "Comment added" : r.kind === "update" ? "Case fields updated" : "Case closed"}; the reply was lost (${message}), and re-reading the case confirmed the write` };
      this.save(p);
      this.audit(p.caseId, { event: "applied_confirmed_by_reread", actor: "casepilot", proposalId: p.id, error: message, result: p.result });
    }
    return p;
  }

  private markFailed(p: Proposal, error: string): Proposal {
    p.status = "failed";
    p.error = error;
    this.save(p);
    this.audit(p.caseId, { event: "apply_failed", actor: "casepilot", proposalId: p.id, error });
    return p;
  }

  private async countComments(caseId: string, body: string): Promise<number> {
    const c = await this.sf.getCaseById(caseId);
    return c ? c.History.filter((h) => h.Kind === "comment" && h.Body === body).length : 0;
  }

  private async writeLanded(r: WriteRequest, commentsBefore: number): Promise<boolean> {
    const c = await this.sf.getCaseById(r.caseId);
    if (!c) return false;
    if (r.kind === "comment") return c.History.filter((h) => h.Kind === "comment" && h.Body === r.body).length > commentsBefore;
    if (r.kind === "update") return Object.entries(r.fields).every(([k, v]) => (c as unknown as Record<string, unknown>)[k] === v);
    return c.IsClosed;
  }

  private mustGet(id: string): Proposal {
    const p = this.get(id);
    if (!p) throw new Error(`No proposal ${id}.`);
    return p;
  }

  private save(p: Proposal): void {
    writeFileSync(join(this.proposalsDir, `${p.id}.json`), JSON.stringify(p, null, 2));
  }

  audit(caseId: string, entry: Record<string, unknown>): void {
    appendFileSync(join(this.auditDir, `${caseId}.jsonl`), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
  }

  readAudit(caseId: string): Array<Record<string, unknown>> {
    const path = join(this.auditDir, `${caseId}.jsonl`);
    if (!existsSync(path)) return [];
    return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  }

  get rootDir(): string {
    return this.dir;
  }
}

export type { Case };
