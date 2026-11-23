import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Case, PolicyViolation, Proposal, WriteRequest } from "../types.js";
import type { SalesforceClient } from "../salesforce/client.js";
import type { ProposalStore } from "../proposals.js";
import { gatherContext, type CaseContext } from "./context.js";
import { priorityFromRule } from "./priority-rubric.js";
import { triageFromRules } from "./triage-rubric.js";
import type { CaseModel, Draft, ProposedWrite, Triage, Usage } from "./model.js";

export interface RefusedWrite {
  request: WriteRequest;
  rationale: string;
  violations: PolicyViolation[];
}

/** What one agent run produced. Saved as JSON so the person approving can read the reasoning next to the proposals. */
export interface RunRecord {
  runId: string;
  caseNumber: string;
  caseId: string;
  model: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  triage: Triage;
  draft: Draft;
  proposals: Proposal[];
  refused: RefusedWrite[];
  /** The case was already closed when the agent read it. */
  closedAtRun?: boolean;
  usage: Usage;
  /** The agent stops here. Nothing above has touched Salesforce; `casepilot approve <id>` does. */
  status: "awaiting_approval" | "nothing_to_approve";
  contextSummary: { account: string | null; articles: string[]; otherOpenCases: string[] };
}

export interface RunOptions {
  sf: SalesforceClient;
  model: CaseModel;
  store: ProposalStore;
  runsDir?: string;
  now?: () => Date;
}

/**
 * The sub-agent: read, triage, draft, propose, stop. Every proposed write goes through the policy and
 * lands as a pending proposal; a refused write is kept on the record so the reviewer sees what the
 * model tried and why it was stopped.
 */
export async function runCase(caseNumber: string, opts: RunOptions): Promise<RunRecord> {
  const now = opts.now ?? (() => new Date());
  const started = now();
  const c = await opts.sf.getCaseByNumber(caseNumber);
  if (!c) throw new Error(`No case ${caseNumber}.`);
  const ctx = await gatherContext(opts.sf, c);
  const triage = triageFromRules(priorityFromRule(await opts.model.triage(ctx)));
  const first = await opts.model.draft(ctx, triage);
  const draft = opts.model.revise ? await opts.model.revise(ctx, triage, first) : first;

  const proposals: Proposal[] = [];
  const refused: RefusedWrite[] = [];
  for (const w of draft.proposed_writes) {
    const req = toRequest(c.Id, w);
    if (w.kind === "update") {
      // The status, priority and type update is built from the triage below. A model-written update is
      // still checked, so a value the policy forbids is recorded as a wrong write the model attempted.
      const violations = await opts.store.check(req);
      if (violations.length > 0) refused.push({ request: req, rationale: w.rationale, violations });
      continue;
    }
    const res = await opts.store.propose(req, w.rationale, draft.evidence, `agent:${opts.model.name}`);
    if (res.proposal) proposals.push(res.proposal);
    else refused.push({ request: req, rationale: w.rationale, violations: res.violations });
  }

  const update = updateFromTriage(c, triage);
  if (update) {
    const req: WriteRequest = { kind: "update", caseId: c.Id, fields: update };
    const why = `Triage: ${triage.category}, ${triage.priority}, escalate to ${triage.escalate_to}${triage.escalation_rule ? ` (${triage.escalation_rule})` : ""}. ${triage.summary}`;
    const res = await opts.store.propose(req, why, draft.evidence, `agent:${opts.model.name}`);
    if (res.proposal) proposals.push(res.proposal);
    else refused.push({ request: req, rationale: why, violations: res.violations });
  }

  const finished = now();
  const record: RunRecord = {
    runId: `run_${started.toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}_${caseNumber}`,
    caseNumber, caseId: c.Id, model: opts.model.name,
    startedAt: started.toISOString(), finishedAt: finished.toISOString(), durationMs: finished.getTime() - started.getTime(),
    triage, draft, proposals, refused, closedAtRun: c.IsClosed, usage: opts.model.usage(),
    status: proposals.length > 0 ? "awaiting_approval" : "nothing_to_approve",
    contextSummary: summarize(ctx),
  };
  if (opts.runsDir) {
    mkdirSync(opts.runsDir, { recursive: true });
    writeFileSync(join(opts.runsDir, `${record.runId}.json`), JSON.stringify(record, null, 2));
  }
  opts.store.audit(c.Id, { event: "agent_run", actor: `agent:${opts.model.name}`, runId: record.runId, model: record.model, triage, proposals: proposals.map((p) => p.id), refused: refused.map((r) => r.violations.map((v) => v.rule)) });
  return record;
}

/** Case Type for a triage category: what the org's Type picklist says about the case. */
export function typeFor(triage: Triage): string {
  if (/^\s*K1\b/.test(triage.category_rule ?? "") || triage.escalate_to === "legal_privacy") return "Legal Request";
  switch (triage.category) {
    case "Billing": return "Billing";
    case "Feature": return "Feature Request";
    case "Access": case "Device": case "API": case "Data": return "Problem";
    default: return "Question";
  }
}

/**
 * The one case update a run proposes, built in code from the triage: Status Escalated when the case
 * leaves Tier 1, and the priority and type when they differ from what was filed. Null when nothing
 * should change, or the case is closed (closed cases stay closed).
 */
export function updateFromTriage(c: Case, triage: Triage): Record<string, string> | null {
  if (c.IsClosed) return null;
  const fields: Record<string, string> = {};
  if (triage.escalate_to !== "none") fields.Status = "Escalated";
  if (triage.priority !== c.Priority) fields.Priority = triage.priority;
  if (Object.keys(fields).length === 0) return null;
  const type = typeFor(triage);
  if (type !== c.Type) fields.Type = type;
  return fields;
}

export function toRequest(caseId: string, w: ProposedWrite): WriteRequest {
  switch (w.kind) {
    case "comment": return { kind: "comment", caseId, body: w.body, isPublic: w.is_public };
    case "update": return { kind: "update", caseId, fields: w.fields };
    case "close": return w.note ? { kind: "close", caseId, reason: w.reason, note: w.note } : { kind: "close", caseId, reason: w.reason };
  }
}

function summarize(ctx: CaseContext): RunRecord["contextSummary"] {
  return {
    account: ctx.account ? `${ctx.account.Name} (${ctx.account.Tier__c})` : null,
    articles: ctx.articles.map((a) => a.ArticleNumber),
    otherOpenCases: ctx.accountCases.filter((x) => !x.IsClosed).map((x) => x.CaseNumber),
  };
}
