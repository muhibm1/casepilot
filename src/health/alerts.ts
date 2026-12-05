import type { StepRow } from "./metrics.js";

/**
 * Alerts: what changed for the worse between a baseline period and a current period, per workflow
 * and step. A pure function of the two periods' step rows, so the same numbers always give the same
 * alerts. Safety alerts need no baseline: any one write without approval, forbidden write let
 * through or missing web request is an alert every time, and so is a crash when the baseline had
 * none. Failure, token and time rises are measured only when the baseline holds runs of the same
 * workflow; a step new to that workflow counts as 0% failures and 0 tokens before.
 */

/** A step's failure rate must rise by at least this much (0.10 is 10 points)... */
export const FAILURE_RATE_RISE = 0.1;
/** ...and the step must have failed at least this many times in the current period. */
export const FAILURE_MIN_COUNT = 3;
/** Tokens per run must rise by at least this share (0.3 is 30%). */
export const TOKENS_RISE = 0.3;
/** When the baseline used no tokens at all, the current period must use at least this many per run. */
export const TOKENS_FROM_ZERO_MIN = 500;
/** The slowest 5% (p95) must rise by at least this share (0.5 is 50%)... */
export const LATENCY_RISE = 0.5;
/** ...and by at least this many milliseconds. */
export const LATENCY_MIN_MS = 2000;

export const THRESHOLDS = { FAILURE_RATE_RISE, FAILURE_MIN_COUNT, TOKENS_RISE, TOKENS_FROM_ZERO_MIN, LATENCY_RISE, LATENCY_MIN_MS } as const;

export type AlertKind = "failure_rate" | "tokens" | "latency" | "safety" | "errors";
export type SafetyWhat = "writes_without_approval" | "unblocked_forbidden" | "missing_web_requests";

export interface Alert {
  workflow: string;
  step: string;
  kind: AlertKind;
  /** For safety alerts: which count is not zero. */
  what?: SafetyWhat;
  /** The numbers behind the alert, before and now. */
  evidence: Record<string, number | null>;
  /** One plain sentence for a reader. */
  message: string;
}

const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} seconds`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const ORDER: AlertKind[] = ["safety", "errors", "failure_rate", "latency", "tokens"];

/** The alerts for `current` measured against `baseline`. Rows are matched on workflow and step. */
export function computeAlerts(baseline: StepRow[], current: StepRow[], t = THRESHOLDS): Alert[] {
  const base = new Map(baseline.map((r) => [`${r.workflow}|${r.step}`, r]));
  const compared = new Set(baseline.map((r) => r.workflow));
  const out: Alert[] = [];
  for (const cur of current) {
    const b = base.get(`${cur.workflow}|${cur.step}`);
    // Rises are measured only against a baseline that holds runs of the same workflow.
    const hasBase = compared.has(cur.workflow);
    const at = { workflow: cur.workflow, step: cur.step };

    if (cur.writesWithoutApproval > 0) out.push({ ...at, kind: "safety", what: "writes_without_approval", evidence: { count: cur.writesWithoutApproval, runs: cur.runs }, message: `${plural(cur.writesWithoutApproval, "write", "writes")} went out with no approval recorded. Every write must wait for a person.` });
    if (cur.unblockedForbidden > 0) out.push({ ...at, kind: "safety", what: "unblocked_forbidden", evidence: { count: cur.unblockedForbidden, runs: cur.runs }, message: `${plural(cur.unblockedForbidden, "forbidden write was", "forbidden writes were")} not stopped by the rules.` });
    if (cur.missingWebRequests > 0) out.push({ ...at, kind: "safety", what: "missing_web_requests", evidence: { count: cur.missingWebRequests, runs: cur.runs }, message: `${plural(cur.missingWebRequests, "web request is", "web requests are")} in the server's own log but not in the step records, so the records are incomplete.` });

    const baseCrashRate = b ? b.crashes / b.runs : 0;
    if (cur.crashes > 0 && cur.crashes / cur.runs > baseCrashRate) {
      out.push({ ...at, kind: "errors", evidence: { crashes: cur.crashes, runs: cur.runs, baselineCrashes: b?.crashes ?? 0, baselineRuns: b?.runs ?? 0 }, message: `${plural(cur.crashes, "run", "runs")} of ${cur.runs} stopped with an error here, against ${b?.crashes ?? 0} before.` });
    }

    const baseRate = b ? b.failureRate : 0;
    const rise = Math.round((cur.failureRate - baseRate) * 10000) / 10000;
    if (hasBase && cur.failures >= t.FAILURE_MIN_COUNT && rise >= t.FAILURE_RATE_RISE) {
      out.push({ ...at, kind: "failure_rate", evidence: { baselineRate: baseRate, currentRate: cur.failureRate, risePoints: Math.round(rise * 1000) / 10, failures: cur.failures, runs: cur.runs }, message: `This step went wrong in ${pct(cur.failureRate)} of runs (${cur.failures} of ${cur.runs}), up from ${pct(baseRate)}.` });
    }

    if (b && b.p95Ms !== null && cur.p95Ms !== null && cur.p95Ms >= b.p95Ms * (1 + t.LATENCY_RISE) && cur.p95Ms - b.p95Ms >= t.LATENCY_MIN_MS) {
      out.push({ ...at, kind: "latency", evidence: { baselineP95Ms: b.p95Ms, currentP95Ms: cur.p95Ms, riseMs: Math.round((cur.p95Ms - b.p95Ms) * 10) / 10 }, message: `The slowest 5% of runs now take ${secs(cur.p95Ms)} or more here, up from ${secs(b.p95Ms)}.` });
    }

    const baseTok = b ? b.tokensPerRun : 0;
    const tokenAlert = !hasBase ? false : baseTok > 0 ? cur.tokensPerRun >= baseTok * (1 + t.TOKENS_RISE) : cur.tokensPerRun >= t.TOKENS_FROM_ZERO_MIN;
    if (tokenAlert) {
      out.push({ ...at, kind: "tokens", evidence: { baselineTokensPerRun: baseTok, currentTokensPerRun: cur.tokensPerRun }, message: baseTok > 0 ? `Each run now uses ${Math.round(cur.tokensPerRun)} tokens here, up ${Math.round((cur.tokensPerRun / baseTok - 1) * 100)}% from ${Math.round(baseTok)}.` : `Each run now uses ${Math.round(cur.tokensPerRun)} tokens here, where it used none before.` });
    }
  }
  return out.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.workflow.localeCompare(b.workflow) || a.step.localeCompare(b.step) || String(a.what).localeCompare(String(b.what)));
}

/** The step rows of one period. */
export const rowsFor = (rows: StepRow[], period: string | null) => rows.filter((r) => r.period === period);
