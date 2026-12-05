import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { importAgentOps } from "./agentops.js";
import { computeAlerts, rowsFor, THRESHOLDS } from "./alerts.js";
import { ledgerLine } from "./gate-line.js";
import { buildModel, DEFAULT_WORKFLOW, readTraceDir, type HealthModel, type Period, type PeriodSpec, type Run } from "./load.js";
import { computeMetrics } from "./metrics.js";
import { renderPage, waterfallRuns, type HealthData } from "./page.js";

/**
 * `casepilot health`: loads the trace files, computes the numbers and alerts, and writes the page.
 * The current period is the newest one with runs and the baseline the one before it, unless the
 * caller names them.
 */

export interface HealthOptions {
  traces?: string;
  agentops?: string;
  out: string;
  simulated?: boolean;
  periods?: PeriodSpec;
  baseline?: string;
  current?: string;
  /** The gate ledger to read; absent file means no gate line. */
  ledgerPath?: string;
  /** Ask the release gate for its verdict when the ledger exists (reads files only, calls no model). */
  gateVerdict?: (release: { name: string; fingerprint: string }) => Promise<string | null>;
  now?: Date;
}

/** Reads `--periods` from a JSON file: a list of {id, label, from, to}, with times as ISO strings or milliseconds. */
export function readPeriodsFile(path: string): Period[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Array<{ id: string; label?: string; from: string | number; to: string | number }>;
  const t = (v: string | number) => (typeof v === "number" ? v : Date.parse(v));
  return raw.map((p) => {
    const from = t(p.from);
    const to = t(p.to);
    if (!p.id || !Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new Error(`Period "${p.id}" needs an id and a from time before its to time.`);
    return { id: p.id, label: p.label ?? p.id, from, to };
  });
}

/** Loads CasePilot traces and, optionally, AgentOps runs into one model. */
export function loadAll(opts: { traces?: string; agentops?: string; periods?: PeriodSpec }): HealthModel {
  const runs: Run[] = [];
  const skipped: HealthModel["skipped"] = [];
  if (opts.traces) {
    if (!existsSync(opts.traces)) throw new Error(`No trace directory at ${opts.traces}.`);
    const r = readTraceDir(opts.traces, DEFAULT_WORKFLOW);
    runs.push(...r.runs);
    skipped.push(...r.skipped);
  }
  if (opts.agentops) {
    if (!existsSync(opts.agentops)) throw new Error(`No AgentOps directory at ${opts.agentops}.`);
    const r = importAgentOps(opts.agentops);
    runs.push(...r.runs);
    skipped.push(...r.skipped);
  }
  return buildModel(runs, opts.periods ?? "day", skipped);
}

/** The release most runs of the default workflow used in a period (all periods when it has none). */
export function releaseInUse(runs: Run[], period: string | null): { name: string; fingerprint: string } | null {
  const pick = (rs: Run[]) => {
    const count = new Map<string, { rel: { name: string; fingerprint: string }; n: number; last: number }>();
    for (const r of rs) {
      if (!r.release) continue;
      const e = count.get(r.release.fingerprint) ?? { rel: r.release, n: 0, last: 0 };
      e.n += 1;
      e.last = Math.max(e.last, r.time);
      count.set(r.release.fingerprint, e);
    }
    return [...count.values()].sort((a, b) => b.n - a.n || b.last - a.last)[0]?.rel ?? null;
  };
  const mine = runs.filter((r) => r.workflow === DEFAULT_WORKFLOW);
  return pick(mine.filter((r) => r.period === period)) ?? pick(mine);
}

/** Everything the page shows, computed without writing anything. */
export async function computeHealth(opts: Omit<HealthOptions, "out">): Promise<{ data: HealthData; model: HealthModel }> {
  const model = loadAll(opts);
  const metrics = computeMetrics(model);
  const withRuns = model.periods.filter((p) => metrics.workflows.some((w) => w.period === p.id)).map((p) => p.id);
  for (const id of [opts.current, opts.baseline]) if (id !== undefined && !model.periods.some((p) => p.id === id)) throw new Error(`No period "${id}". Periods: ${model.periods.map((p) => p.id).join(", ") || "none"}.`);
  const current = opts.current ?? withRuns.at(-1) ?? null;
  const before = current === null ? [] : withRuns.slice(0, withRuns.indexOf(current));
  const baseline = opts.baseline ?? before.at(-1) ?? null;
  const alerts = current === null ? [] : computeAlerts(baseline === null ? [] : rowsFor(metrics.steps, baseline), rowsFor(metrics.steps, current));
  const release = releaseInUse(model.runs, current);
  const ledger = opts.ledgerPath ? ledgerLine(release?.fingerprint ?? null, opts.ledgerPath) : null;
  let verdict: string | null = null;
  if (release && ledger !== null && opts.gateVerdict) {
    try { verdict = await opts.gateVerdict(release); } catch (err) { verdict = `The gate could not give a verdict: ${(err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 160)}`; }
  }
  const notRun = model.skipped.filter((s) => s.why.startsWith("listed but no trace file")).length;
  const data: HealthData = {
    schema: 1,
    simulated: opts.simulated === true,
    periods: model.periods,
    baseline,
    current,
    release,
    gate: { ledgerLine: ledger, verdict },
    thresholds: { ...THRESHOLDS },
    runCounts: { loaded: model.runs.length, inPeriods: model.runs.filter((r) => r.period !== null).length, skippedFiles: model.skipped.length - notRun, listedNotRun: notRun },
    workflows: metrics.workflows,
    steps: metrics.steps,
    alerts,
  };
  return { data, model };
}

/** Computes the health numbers and writes the page to `opts.out`. */
export async function writeHealthPage(opts: HealthOptions): Promise<{ path: string; data: HealthData }> {
  const { data, model } = await computeHealth(opts);
  const html = renderPage(data, waterfallRuns(model.runs, data.current, 120), opts.now ?? new Date());
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, html);
  return { path: opts.out, data };
}

/** The gate's verdict for a release, when a release file of that name exists and has the same fingerprint. Reads files only. */
export async function gateVerdictFor(root: string, release: { name: string; fingerprint: string }): Promise<string | null> {
  if (!existsSync(join(root, "releases", `${release.name}.json`))) return null;
  const { loadReleaseConfig, fingerprint } = await import("../release.js");
  const cfg = loadReleaseConfig(release.name);
  if (fingerprint(cfg, root).release !== release.fingerprint) return `The release file ${release.name} has changed since these runs, so the gate verdict below would be for a different release.`;
  const { checkRelease, PRODUCTION_FLOOR_PCT } = await import("../gate/gate.js");
  const v = checkRelease(cfg, cfg.name === "production" ? { floorPct: PRODUCTION_FLOOR_PCT } : {});
  const word = v.decision === "ship" ? "ship" : v.decision === "block" ? "block" : "run again";
  return `Latest gate verdict: ${word}. ${v.reasons.join(" ")}`;
}
