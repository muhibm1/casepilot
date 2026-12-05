import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Span } from "../trace/tracer.js";

/**
 * Loads step records (trace files) into one in-memory model for the health page. A run is one trace
 * file: one case worked by CasePilot, or one imported run of another agent. Runs are grouped by
 * workflow, release fingerprint and time window. Trace files carry no wall clock of their own, so a
 * run's time is its "startedAt" field when one exists and the file's modification time otherwise;
 * callers can also pass the time windows (periods) themselves.
 *
 * Only ids, rule names, counts, hashes and timings are kept. Nothing here reads case text, and the
 * trace files hold none (the tracer never records it).
 */

export type { Span } from "../trace/tracer.js";

export interface StepScore { step: string; ok: boolean | null; detail?: string }
export interface Witness { traced: number; logged: number; missingFromTrace: number; missingFromLog: number }

export interface Run {
  /** The trace id, unique per run. */
  id: string;
  workflow: string;
  /** The file the run came from, relative to the directory that was loaded. */
  source: string;
  /** What a reader sees: a case number for CasePilot, a run id for an imported run. */
  label: string;
  model: string | null;
  release: { name: string; fingerprint: string } | null;
  /** Milliseconds since 1970. */
  time: number;
  timeSource: "startedAt" | "mtime";
  /** The id of the period the run falls in; null when it falls in none of the periods asked for. */
  period: string | null;
  steps: StepScore[];
  witness: Witness | null;
  spans: Span[];
}

export interface Period { id: string; label: string; from: number; to: number }
export type PeriodSpec = "day" | "hour" | "all" | Period[];

export interface HealthModel {
  runs: Run[];
  periods: Period[];
  skipped: Array<{ source: string; why: string }>;
}

export const DEFAULT_WORKFLOW = "casepilot";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A date as "4 Dec 2026" (UTC), with no dashes, for page copy. */
export function dayLabel(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yield* walk(p);
    else yield p;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** True when `v` has the shape of one span from the tracer. */
export function isSpan(v: unknown): v is Span {
  return isObj(v) && typeof v.id === "string" && (v.parent === null || typeof v.parent === "string") && typeof v.kind === "string"
    && typeof v.name === "string" && typeof v.start === "number" && typeof v.durationMs === "number" && typeof v.ok === "boolean" && isObj(v.attrs);
}

/** One parsed trace file as a run, or the reason it cannot be one. Exported for the importer and the tests. */
export function runFromTrace(raw: unknown, source: string, mtimeMs: number, workflow: string): Run | string {
  if (!isObj(raw)) return "not a JSON object";
  if (!Array.isArray(raw.spans) || !raw.spans.every(isSpan)) return "no valid spans list";
  const started = typeof raw.startedAt === "string" ? Date.parse(raw.startedAt) : NaN;
  const steps = isObj(raw.steps) && Array.isArray(raw.steps.steps)
    ? raw.steps.steps.filter((s): s is StepScore => isObj(s) && typeof s.step === "string" && (s.ok === null || typeof s.ok === "boolean"))
    : [];
  const w = raw.witness;
  const witness = isObj(w) && ["traced", "logged", "missingFromTrace", "missingFromLog"].every((k) => typeof w[k] === "number") ? (w as unknown as Witness) : null;
  const rel = raw.release;
  const release = isObj(rel) && typeof rel.name === "string" && typeof rel.fingerprint === "string" ? { name: rel.name, fingerprint: rel.fingerprint } : null;
  const id = typeof raw.traceId === "string" ? raw.traceId : source;
  const label = typeof raw.caseNumber === "string" ? raw.caseNumber : typeof raw.label === "string" ? raw.label : id.slice(0, 12);
  return {
    id,
    workflow: typeof raw.workflow === "string" ? raw.workflow : workflow,
    source,
    label,
    model: typeof raw.model === "string" ? raw.model : null,
    release,
    time: Number.isFinite(started) ? started : mtimeMs,
    timeSource: Number.isFinite(started) ? "startedAt" : "mtime",
    period: null,
    steps: steps.map((s) => ({ step: s.step, ok: s.ok })),
    witness: witness ? { traced: witness.traced, logged: witness.logged, missingFromTrace: witness.missingFromTrace, missingFromLog: witness.missingFromLog } : null,
    spans: raw.spans as Span[],
  };
}

/** Reads every *.json trace file under `dir`, at any depth. Files that are not traces are listed as skipped, never guessed at. */
export function readTraceDir(dir: string, workflow = DEFAULT_WORKFLOW): { runs: Run[]; skipped: HealthModel["skipped"] } {
  const runs: Run[] = [];
  const skipped: HealthModel["skipped"] = [];
  const seen = new Set<string>();
  for (const path of walk(dir)) {
    if (!path.endsWith(".json")) continue;
    const source = relative(dir, path);
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(path, "utf8")); } catch { skipped.push({ source, why: "not valid JSON" }); continue; }
    const run = runFromTrace(raw, source, statSync(path).mtimeMs, workflow);
    if (typeof run === "string") { skipped.push({ source, why: run }); continue; }
    if (seen.has(run.id)) { skipped.push({ source, why: "same trace id as another file" }); continue; }
    seen.add(run.id);
    runs.push(run);
  }
  runs.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
  return { runs, skipped };
}

/** The periods for a set of runs: whole UTC days or hours that hold at least one run, one period for everything, or the caller's own list. */
export function makePeriods(runs: Run[], spec: PeriodSpec): Period[] {
  if (Array.isArray(spec)) return [...spec].sort((a, b) => a.from - b.from);
  if (runs.length === 0) return [];
  if (spec === "all") {
    const from = Math.min(...runs.map((r) => r.time));
    const to = Math.max(...runs.map((r) => r.time)) + 1;
    return [{ id: "all", label: from === to - 1 ? dayLabel(from) : `${dayLabel(from)} to ${dayLabel(to - 1)}`, from, to }];
  }
  const size = spec === "day" ? 86_400_000 : 3_600_000;
  const starts = [...new Set(runs.map((r) => Math.floor(r.time / size) * size))].sort((a, b) => a - b);
  return starts.map((from) => {
    const iso = new Date(from).toISOString();
    const id = spec === "day" ? iso.slice(0, 10) : iso.slice(0, 13) + "h";
    const label = spec === "day" ? dayLabel(from) : `${dayLabel(from)}, ${iso.slice(11, 13)}:00 UTC`;
    return { id, label, from, to: from + size };
  });
}

/** Sets each run's period: the first period whose window holds its time, or null. */
export function assignPeriods(runs: Run[], periods: Period[]): void {
  for (const r of runs) r.period = periods.find((p) => r.time >= p.from && r.time < p.to)?.id ?? null;
}

/** Runs grouped by workflow, release fingerprint and period; the key joins the three with "|". */
export function groupRuns(runs: Run[]): Map<string, Run[]> {
  const out = new Map<string, Run[]>();
  for (const r of runs) {
    const key = `${r.workflow}|${r.release?.fingerprint ?? "none"}|${r.period ?? "none"}`;
    out.set(key, [...(out.get(key) ?? []), r]);
  }
  return out;
}

/** Builds the model from already read runs: makes the periods and places each run in one. */
export function buildModel(runs: Run[], spec: PeriodSpec = "day", skipped: HealthModel["skipped"] = []): HealthModel {
  const periods = makePeriods(runs, spec);
  assignPeriods(runs, periods);
  return { runs, periods, skipped };
}

/** Loads one CasePilot trace directory into the model. */
export function loadHealth(dir: string, opts: { workflow?: string; periods?: PeriodSpec } = {}): HealthModel {
  const { runs, skipped } = readTraceDir(dir, opts.workflow ?? DEFAULT_WORKFLOW);
  return buildModel(runs, opts.periods ?? "day", skipped);
}
