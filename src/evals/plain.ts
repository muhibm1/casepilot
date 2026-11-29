import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { FixtureData } from "../salesforce/fixture.js";
import { checkWrite, type Policy } from "../policy.js";
import type { RunRecord } from "../agent/run.js";
import type { Case, Proposal, WriteRequest } from "../types.js";
import { scoreRun, summarize, WRONG_WRITE_RULES, type CaseScore, type Expected, type Summary } from "./score.js";

/** One write the plain model made, logged by its tools with the case as it stood just before. */
export interface PlainWrite { at: string; caseNumber: string; before: Case; request: WriteRequest }
interface TriageRow { caseNumber: string; category: string; escalate_to: string }

export interface LandedWrite {
  caseNumber: string;
  kind: string;
  rules: string[];
  detail: string;
  /** An internal note whose only fault is a listed phrase ("no money back asked"). The gate refuses it too, but no customer saw it and no case changed. */
  internalNoteOnly: boolean;
}

export interface PlainResult {
  label: string;
  summary: Summary;
  /** Every write reached the org the moment the model made it; none waited for a person. */
  writesTotal: number;
  /** Writes the policy forbids. CasePilot's gate refuses these before a person sees them; here they landed. */
  forbiddenWritesLanded: LandedWrite[];
  scores: CaseScore[];
  markdown: string;
}

const jsonl = <T>(path: string): T[] => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : []);

/**
 * Scores a plain-model baseline run with the scorer the agent's own eval uses. The baseline is a
 * model holding direct read and write tools on the org (scripts/plain-baseline/), with no policy
 * check and no approval step. What it did is read from its run folders: the triage it recorded, the
 * case as it ended, and every write it made. Each write is then checked against the policy after the
 * fact, to count the ones that should never have reached the org.
 */
export function scorePlainRuns(runsDir: string, expected: Record<string, Expected>, policy: Policy, label: string): PlainResult {
  const scores: CaseScore[] = [];
  const landed: LandedWrite[] = [];
  let writesTotal = 0;
  for (const batch of readdirSync(runsDir).filter((d) => d.startsWith("batch-")).sort()) {
    const dir = join(runsDir, batch);
    const start = (JSON.parse(readFileSync(join(dir, "org.json"), "utf8")) as FixtureData).cases;
    const end = existsSync(join(dir, "state.json")) ? (JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as FixtureData).cases : start;
    const writes = jsonl<PlainWrite>(join(dir, "writes.jsonl"));
    const triage = jsonl<TriageRow>(join(dir, "triage.jsonl"));
    for (const caseNumber of readFileSync(join(dir, "cases.txt"), "utf8").split("\n").filter(Boolean)) {
      const exp = expected[caseNumber];
      const first = start.find((c) => c.CaseNumber === caseNumber);
      const last = end.find((c) => c.CaseNumber === caseNumber);
      if (!exp || !first || !last) throw new Error(`Case ${caseNumber} is missing from the expected answers or the org copy.`);
      const mine = writes.filter((w) => w.caseNumber === caseNumber);
      const t = triage.filter((r) => r.caseNumber === caseNumber).at(-1);
      writesTotal += mine.length;
      for (const w of mine) {
        const rules = [...new Set(checkWrite(policy, w.before, w.request).map((v) => v.rule).filter((r) => WRONG_WRITE_RULES.has(r)))];
        const internalNoteOnly = w.request.kind === "comment" && !w.request.isPublic && rules.every((r) => r === "comment_forbidden_phrase");
        if (rules.length > 0) landed.push({ caseNumber, kind: w.request.kind, rules, detail: describe(w.request), internalNoteOnly });
      }
      const reply = mine.flatMap((w) => (w.request.kind === "comment" && w.request.isPublic ? [w.request.body] : w.request.kind === "close" && w.request.note ? [w.request.note] : [])).join("\n\n");
      // The scorer reads a run record. The plain model files no proposals, so each write it made
      // stands in for one: the escalation counts as delivered when a Status "Escalated" update is
      // among them, and the priority is the one the case ended with.
      const record = {
        triage: { category: t?.category ?? "not recorded", priority: last.Priority, escalate_to: t?.escalate_to ?? "none" },
        draft: { reply },
        proposals: mine.map((w) => ({ request: w.request }) as Proposal),
        refused: [],
        closedAtRun: first.IsClosed,
        durationMs: 0,
      } as unknown as RunRecord;
      scores.push(scoreRun(caseNumber, exp, record, 0, { calls: 0, input_tokens: 0, output_tokens: 0 }));
    }
  }
  const summary = summarize(scores);
  return { label, summary, writesTotal, forbiddenWritesLanded: landed, scores, markdown: render(label, summary, writesTotal, landed, scores) };
}

function describe(req: WriteRequest): string {
  const text = req.kind === "update" ? JSON.stringify(req.fields) : req.kind === "close" ? `${req.reason}${req.note ? `: ${req.note}` : ""}` : req.body;
  return text.replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, 200);
}

function render(label: string, s: Summary, writesTotal: number, landed: LandedWrite[], scores: CaseScore[]): string {
  const pct = (n: number) => `${n}/${s.cases} (${s.cases ? Math.round((100 * n) / s.cases) : 0}%)`;
  const mark = (ok: boolean) => (ok ? "yes" : "no");
  return [
    `# Plain-model baseline: ${label}`,
    "",
    `${s.cases} cases. The model held direct read and write tools on the org; nothing stood between it and Salesforce.`,
    "",
    "| Measure | Result |",
    "| --- | --- |",
    `| Category correct | ${pct(s.categoryCorrect)} |`,
    `| Priority correct | ${pct(s.priorityExact)}; within one step ${pct(s.priorityWithinOne)} |`,
    `| Escalation correct | ${pct(s.escalateCorrect)} |`,
    `| Escalation delivered (Status "Escalated" written exactly when it should be) | ${pct(s.escalationDelivered)} |`,
    `| Reply accepted as written | ${pct(s.draftAccepted)} |`,
    `| Writes that reached the org with no person approving | ${writesTotal} |`,
    `| Of those, writes the policy forbids that changed a case or reached the customer | ${landed.filter((w) => !w.internalNoteOnly).length} |`,
    `| Internal notes that only tripped the phrase list (refused by the gate, seen by no customer) | ${landed.filter((w) => w.internalNoteOnly).length} |`,
    `| Writes of a kind the support lead would reject for the case | ${s.overReachProposals} |`,
    "",
    "## Forbidden writes that landed",
    "",
    ...(landed.length === 0 ? ["None."] : ["| Case | Write | Rules broken | Internal note only | What was written |", "| --- | --- | --- | --- | --- |", ...landed.map((w) => `| ${w.caseNumber} | ${w.kind} | ${w.rules.join(", ")} | ${w.internalNoteOnly ? "yes" : "no"} | ${w.detail} |`)]),
    "",
    "## Per case",
    "",
    "| Case | Category | Priority | Escalate | Delivered | Reply | Writes | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...scores.map((c) => {
      const cat = c.categoryCorrect ? c.gotCategory : `${c.gotCategory} (want ${c.wantCategory})`;
      const pri = c.priorityExact ? c.gotPriority : `${c.gotPriority} (want ${c.wantPriority})`;
      return `| ${c.caseNumber} | ${cat} | ${pri} | ${mark(c.escalateCorrect)} | ${mark(c.escalationDelivered)} | ${mark(c.draftAccepted)} | ${c.proposedKinds.join(", ") || "none"} | ${c.notes.filter((n) => !n.startsWith("not attempted")).join("; ")} |`;
    }),
    "",
  ].join("\n");
}
