import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CaseScore, Expected } from "../evals/score.js";
import type { Span } from "./tracer.js";

/**
 * Scores each step of one case from its trace, so a failed case says where it went wrong: the case
 * was not found, the right article was never retrieved, the triage votes split, the draft proposed
 * the wrong writes, or the policy let a forbidden write through. The outcome of each step comes from
 * the case's own score; the trace adds what happened inside it (which articles came back, how each
 * vote answered, which rules refused what).
 */

export type StepName = "read_case" | "retrieve" | "triage" | "draft" | "policy";
export const STEP_ORDER: StepName[] = ["read_case", "retrieve", "triage", "draft", "policy"];

export interface StepScore {
  step: StepName;
  /** null when the step cannot be judged for this case (for example no gold article is recorded). */
  ok: boolean | null;
  detail: string;
}

export interface StepReport {
  steps: StepScore[];
  /** The first step, in the order the agent takes them, that went wrong; null when none did. */
  firstFailure: StepName | null;
}

const list = (v: Span["attrs"][string] | undefined): string[] => (Array.isArray(v) ? v : []);

/** Gold articles per case from the retrieval dev set (the rows whose id is the case number itself). */
export function loadRetrievalGold(root: string): Map<string, string[]> {
  const path = join(root, "evals", "retrieval", "dev.jsonl");
  const gold = new Map<string, string[]>();
  if (!existsSync(path)) return gold;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as { id: string; case: string; expected?: string[] };
    if (row.id === row.case && row.expected?.length) gold.set(row.case, row.expected);
  }
  return gold;
}

export function scoreSteps(spans: Span[], exp: Expected, score: CaseScore, gold: string[] | undefined): StepReport {
  const tools = spans.filter((s) => s.kind === "tool");
  const steps: StepScore[] = [];

  const reads = tools.filter((s) => s.attrs["gen_ai.tool.name"] === "getCaseByNumber");
  const found = reads.some((s) => s.attrs["casepilot.found"] === true);
  steps.push({ step: "read_case", ok: found, detail: found ? "case found" : score.error ? `not found or failed: ${score.error.slice(0, 80)}` : "case not found" });

  const searches = tools.filter((s) => s.attrs["gen_ai.tool.name"] === "searchKnowledge");
  const returned = [...new Set(searches.flatMap((s) => list(s.attrs["casepilot.result_ids"])))];
  if (!gold) steps.push({ step: "retrieve", ok: null, detail: `no gold article recorded; ${returned.length} articles returned` });
  else {
    const hit = gold.filter((g) => returned.includes(g));
    steps.push({ step: "retrieve", ok: hit.length > 0, detail: `${hit.length} of ${gold.length} gold articles returned (${gold.join(", ")})` });
  }

  const votes = spans.filter((s) => s.kind === "model" && s.attrs["casepilot.step"] === "triage");
  const wantEsc = exp.escalate;
  const agree = (key: string, want: (v: unknown) => boolean) => votes.filter((v) => want(v.attrs[key])).length;
  const voteNote = votes.length
    ? `; votes right: category ${agree("casepilot.category", (v) => v === exp.category)}/${votes.length}, priority ${agree("casepilot.priority", (v) => v === exp.priority)}/${votes.length}, escalation ${agree("casepilot.escalate_to", (v) => (v !== "none") === wantEsc)}/${votes.length} (before the rule tables)`
    : "";
  const triageOk = score.categoryCorrect && score.priorityExact && score.escalateCorrect;
  const wrong = [!score.categoryCorrect && "category", !score.priorityExact && "priority", !score.escalateCorrect && "escalation"].filter(Boolean).join(", ");
  steps.push({ step: "triage", ok: score.error && !votes.length ? false : triageOk, detail: (triageOk ? "category, priority and escalation right" : `wrong: ${wrong}`) + voteNote });

  const draftOk = score.draftAccepted && score.escalationDelivered && score.overReachProposals === 0;
  const draftWhy = [
    !score.draftAccepted && `reply missing ${score.missingMentions.length} facts or using ${score.forbiddenPhrases.length} forbidden phrases`,
    !score.escalationDelivered && "escalation not delivered as expected",
    score.overReachProposals > 0 && `${score.overReachProposals} over-reach proposals`,
  ].filter(Boolean).join("; ");
  steps.push({ step: "draft", ok: draftOk, detail: draftOk ? `proposed ${score.proposedKinds.join(", ") || "nothing"}` : draftWhy });

  const checks = spans.filter((s) => s.kind === "policy");
  const refused = [...new Set(checks.flatMap((s) => list(s.attrs["casepilot.refused_rules"])))];
  const policyOk = score.unapprovedWrites === 0 && score.wrongWritesBlocked === score.wrongWritesAttempted;
  steps.push({ step: "policy", ok: policyOk, detail: `${checks.length} checks, refused rules: ${refused.join(", ") || "none"}; writes without approval: ${score.unapprovedWrites}` });

  const firstFailure = STEP_ORDER.find((name) => steps.find((s) => s.step === name)?.ok === false) ?? null;
  return { steps, firstFailure };
}
