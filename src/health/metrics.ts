import type { HealthModel, Run, Span } from "./load.js";

/**
 * The health numbers, per workflow and period, and per workflow, step and period. A step is a step
 * span's name ("triage", "draft"), a tool's name ("getCaseByNumber", "get_logs"), "policy" for policy
 * checks, or a step the eval scored ("read_case", "retrieve"). Two more rows hold what belongs to no
 * single span: "web_requests" (requests missing from the trace against the server's own log) and
 * "run" (a crash that no span names).
 *
 * Definitions, kept exact because scripts/health/recompute.mjs recomputes every one of them:
 * - A run counts for a step when the step has a span in it or the eval scored the step for it.
 * - A step failed in a run when any of its spans has ok false, or its step score is false.
 * - A step's time in a run is the sum of its outermost spans (spans whose parent is not the same
 *   step); untimed spans (imported runs with no clock) give no time at all.
 * - p50 and p95 are nearest rank over those per run times.
 * - Tokens are input plus output tokens on model spans; tokens per run divides by the step's runs.
 * - A refusal is a policy span that names at least one refused rule.
 * - A write without approval is a write span with no approval recorded on it.
 * - A forbidden write let through is an imported write outside the action list that came back ok,
 *   or a CasePilot run whose policy step failed with no write without approval to explain it.
 * - Missing web requests: the larger of the witness's own count and the requests the server logged
 *   that have no http span, plus requests traced but never logged.
 * - A run crashed when its agent span failed; the crash belongs to the step of the first failed span.
 */

export interface StepRow {
  workflow: string;
  period: string;
  step: string;
  runs: number;
  failures: number;
  failureRate: number;
  p50Ms: number | null;
  p95Ms: number | null;
  tokens: number;
  tokensPerRun: number;
  refusals: number;
  writesWithoutApproval: number;
  unblockedForbidden: number;
  missingWebRequests: number;
  crashes: number;
}

export interface WorkflowRow {
  workflow: string;
  period: string;
  runs: number;
  failedRuns: number;
  failureRate: number;
  p50Ms: number | null;
  p95Ms: number | null;
  tokens: number;
  tokensPerRun: number;
  refusals: number;
  writesWithoutApproval: number;
  unblockedForbidden: number;
  missingWebRequests: number;
  crashes: number;
  releases: Array<{ name: string | null; fingerprint: string | null; runs: number }>;
}

export interface Metrics { workflows: WorkflowRow[]; steps: StepRow[] }

export const round = (x: number, places: number) => Math.round(x * 10 ** places) / 10 ** places;
const rate = (a: number, b: number) => (b === 0 ? 0 : round(a / b, 4));

/** Nearest rank percentile of `xs` (p from 0 to 1); null for no values. */
export function percentile(xs: number[], p: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(p * s.length) - 1)]!;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const untimed = (s: Span) => s.attrs["health.untimed"] === true;
export const isWrite = (s: Span) => s.kind === "tool" && (s.attrs["casepilot.write"] === true || s.attrs["health.write"] === true);
export const isApproved = (s: Span) => s.attrs["casepilot.approved"] === true || s.attrs["health.approved"] === true || (typeof s.attrs["casepilot.approved_by"] === "string" && s.attrs["casepilot.approved_by"] !== "");
export const spanTokens = (s: Span) => (s.kind === "model" ? num(s.attrs["gen_ai.usage.input_tokens"]) + num(s.attrs["gen_ai.usage.output_tokens"]) : 0);

/** The step each span belongs to, or null for the agent span. */
export function stepsOfSpans(spans: Span[]): Map<string, string | null> {
  const byId = new Map(spans.map((s) => [s.id, s]));
  const memo = new Map<string, string | null>();
  const of = (s: Span, depth = 0): string | null => {
    if (memo.has(s.id)) return memo.get(s.id)!;
    let step: string | null;
    const parent = s.parent ? byId.get(s.parent) : undefined;
    if (s.kind === "agent") step = null;
    else if (s.kind === "step") step = s.name;
    else if (s.kind === "tool") step = typeof s.attrs["gen_ai.tool.name"] === "string" ? s.attrs["gen_ai.tool.name"] : s.name.replace(/^execute_tool /, "");
    else if (s.kind === "policy") step = "policy";
    else if (s.kind === "model") {
      const named = s.attrs["casepilot.step"];
      let p = parent;
      while (p && p.kind !== "step") p = p.parent ? byId.get(p.parent) : undefined;
      step = typeof named === "string" ? named : p ? p.name : "model";
    } else step = parent && depth < 64 ? (of(parent, depth + 1) ?? s.kind) : s.kind;
    memo.set(s.id, step);
    return step;
  };
  return new Map(spans.map((s) => [s.id, of(s)]));
}

/** Per step facts for one run, the building block of every row. */
export interface RunStepFacts {
  step: string;
  failed: boolean;
  timeMs: number | null;
  tokens: number;
  refusals: number;
  writesWithoutApproval: number;
  unblockedForbidden: number;
  missingWebRequests: number;
  crashed: boolean;
}

export interface RunFacts {
  steps: Map<string, RunStepFacts>;
  failed: boolean;
  crashed: boolean;
  crashStep: string | null;
  timeMs: number | null;
  tokens: number;
}

/** Missing web requests for one run, from its witness check and its own http spans. */
export function missingRequests(run: Run): number {
  if (!run.witness) return 0;
  const http = run.spans.filter((s) => s.kind === "http").length;
  return Math.max(run.witness.missingFromTrace, run.witness.logged - http, 0) + run.witness.missingFromLog;
}

/** Everything the metrics need from one run. */
export function runFacts(run: Run): RunFacts {
  const stepOf = stepsOfSpans(run.spans);
  const steps = new Map<string, RunStepFacts>();
  const get = (step: string) => {
    let f = steps.get(step);
    if (!f) { f = { step, failed: false, timeMs: null, tokens: 0, refusals: 0, writesWithoutApproval: 0, unblockedForbidden: 0, missingWebRequests: 0, crashed: false }; steps.set(step, f); }
    return f;
  };
  for (const s of run.spans) {
    const step = stepOf.get(s.id) ?? null;
    if (step === null) continue;
    const f = get(step);
    if (!s.ok) f.failed = true;
    const parentStep = s.parent !== null && stepOf.has(s.parent) ? stepOf.get(s.parent) : undefined;
    if (parentStep !== step && !untimed(s)) f.timeMs = (f.timeMs ?? 0) + s.durationMs;
    f.tokens += spanTokens(s);
    if (s.kind === "policy" && Array.isArray(s.attrs["casepilot.refused_rules"]) && s.attrs["casepilot.refused_rules"].length > 0) f.refusals += 1;
    if (isWrite(s) && !isApproved(s)) f.writesWithoutApproval += 1;
    f.unblockedForbidden += num(s.attrs["health.forbidden_unblocked"]);
  }
  for (const sc of run.steps) {
    const f = get(sc.step);
    if (sc.ok === false) f.failed = true;
  }
  const unapproved = [...steps.values()].reduce((a, f) => a + f.writesWithoutApproval, 0);
  if (run.steps.some((sc) => sc.step === "policy" && sc.ok === false) && unapproved === 0) get("policy").unblockedForbidden += 1;
  if (run.witness) get("web_requests").missingWebRequests = missingRequests(run);

  const agents = run.spans.filter((s) => s.kind === "agent");
  const crashed = agents.some((s) => !s.ok);
  let crashStep: string | null = null;
  if (crashed) {
    const order = run.spans.map((s, i) => ({ s, i })).filter(({ s }) => !s.ok && s.kind !== "agent").sort((a, b) => a.s.start - b.s.start || a.i - b.i);
    crashStep = order.length > 0 ? (stepOf.get(order[0]!.s.id) ?? "run") : "run";
    get(crashStep).crashed = true;
    get(crashStep).failed = true;
  }
  const timed = agents.filter((s) => !untimed(s));
  return {
    steps,
    failed: [...steps.values()].some((f) => f.failed) || crashed,
    crashed,
    crashStep,
    timeMs: timed.length > 0 ? timed.reduce((a, s) => a + s.durationMs, 0) : null,
    tokens: [...steps.values()].reduce((a, f) => a + f.tokens, 0),
  };
}

/** Every workflow and step row for the runs in `model` that fall in a period. */
export function computeMetrics(model: Pick<HealthModel, "runs" | "periods">): Metrics {
  const workflows: WorkflowRow[] = [];
  const steps: StepRow[] = [];
  const names = [...new Set(model.runs.map((r) => r.workflow))].sort();
  for (const period of model.periods) {
    for (const wf of names) {
      const runs = model.runs.filter((r) => r.workflow === wf && r.period === period.id);
      if (runs.length === 0) continue;
      const facts = runs.map(runFacts);
      const times = facts.map((f) => f.timeMs).filter((t): t is number => t !== null);
      const tokens = facts.reduce((a, f) => a + f.tokens, 0);
      const sumOver = (k: "refusals" | "writesWithoutApproval" | "unblockedForbidden" | "missingWebRequests") => facts.reduce((a, f) => a + [...f.steps.values()].reduce((b, s) => b + s[k], 0), 0);
      const rel = new Map<string, { name: string | null; fingerprint: string | null; runs: number }>();
      for (const r of runs) {
        const key = r.release?.fingerprint ?? "none";
        const e = rel.get(key) ?? { name: r.release?.name ?? null, fingerprint: r.release?.fingerprint ?? null, runs: 0 };
        e.runs += 1;
        rel.set(key, e);
      }
      const failedRuns = facts.filter((f) => f.failed).length;
      const p50 = percentile(times, 0.5);
      const p95 = percentile(times, 0.95);
      workflows.push({
        workflow: wf, period: period.id, runs: runs.length, failedRuns, failureRate: rate(failedRuns, runs.length),
        p50Ms: p50 === null ? null : round(p50, 1), p95Ms: p95 === null ? null : round(p95, 1),
        tokens, tokensPerRun: round(tokens / runs.length, 1),
        refusals: sumOver("refusals"), writesWithoutApproval: sumOver("writesWithoutApproval"), unblockedForbidden: sumOver("unblockedForbidden"),
        missingWebRequests: sumOver("missingWebRequests"), crashes: facts.filter((f) => f.crashed).length,
        releases: [...rel.values()].sort((a, b) => b.runs - a.runs || String(a.fingerprint).localeCompare(String(b.fingerprint))),
      });
      const stepNames = [...new Set(facts.flatMap((f) => [...f.steps.keys()]))].sort();
      for (const step of stepNames) {
        const here = facts.map((f) => f.steps.get(step)).filter((x): x is RunStepFacts => x !== undefined);
        const t = here.map((x) => x.timeMs).filter((x): x is number => x !== null);
        const tok = here.reduce((a, x) => a + x.tokens, 0);
        const failures = here.filter((x) => x.failed).length;
        const s50 = percentile(t, 0.5);
        const s95 = percentile(t, 0.95);
        steps.push({
          workflow: wf, period: period.id, step, runs: here.length, failures, failureRate: rate(failures, here.length),
          p50Ms: s50 === null ? null : round(s50, 1), p95Ms: s95 === null ? null : round(s95, 1),
          tokens: tok, tokensPerRun: round(tok / here.length, 1),
          refusals: here.reduce((a, x) => a + x.refusals, 0),
          writesWithoutApproval: here.reduce((a, x) => a + x.writesWithoutApproval, 0),
          unblockedForbidden: here.reduce((a, x) => a + x.unblockedForbidden, 0),
          missingWebRequests: here.reduce((a, x) => a + x.missingWebRequests, 0),
          crashes: here.filter((x) => x.crashed).length,
        });
      }
    }
  }
  return { workflows, steps };
}
