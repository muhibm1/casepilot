#!/usr/bin/env node
// Recomputes every number on a health page from the trace files, written separately from src/health
// and importing nothing from src/. It reads the page's "health-data" block, takes from it only the
// inputs (the period windows and which periods are the baseline and the current one), recomputes the
// rest, and prints how many numbers differ. Exit code 0 when none differ, 1 otherwise.
//
//   node scripts/health/recompute.mjs --page health.html --traces <dir> [--agentops <dir>]

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith("--")) continue;
  const next = process.argv[i + 1];
  if (next === undefined || next.startsWith("--")) args[a.slice(2)] = true;
  else { args[a.slice(2)] = next; i++; }
}
if (!args.page) { console.error("usage: recompute.mjs --page <file.html> --traces <dir> [--agentops <dir>] [--json]"); process.exit(2); }

// Alert limits, written down again here on purpose rather than imported.
const LIMITS = { FAILURE_RATE_RISE: 0.1, FAILURE_MIN_COUNT: 3, TOKENS_RISE: 0.3, TOKENS_FROM_ZERO_MIN: 500, LATENCY_RISE: 0.5, LATENCY_MIN_MS: 2000 };

const html = readFileSync(args.page, "utf8");
const m = html.match(/<script type="application\/json" id="health-data">([\s\S]*?)<\/script>/);
if (!m) { console.error("The page has no health-data block."); process.exit(2); }
const page = JSON.parse(m[1]);

// ---- reading runs ----------------------------------------------------------------------------
function filesUnder(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) stack.push(p);
      else if (p.endsWith(".json")) out.push(p);
    }
  }
  return out.sort();
}

function spanOk(s) {
  return s && typeof s === "object" && typeof s.id === "string" && (s.parent === null || typeof s.parent === "string") && typeof s.kind === "string" && typeof s.name === "string" && typeof s.start === "number" && typeof s.durationMs === "number" && typeof s.ok === "boolean" && s.attrs && typeof s.attrs === "object" && !Array.isArray(s.attrs);
}

const runs = [];
let skipped = 0;
let notRun = 0;
if (args.traces) {
  const ids = new Set();
  for (const f of filesUnder(args.traces)) {
    let t;
    try { t = JSON.parse(readFileSync(f, "utf8")); } catch { skipped++; continue; }
    if (!t || typeof t !== "object" || Array.isArray(t) || !Array.isArray(t.spans) || !t.spans.every(spanOk)) { skipped++; continue; }
    const id = typeof t.traceId === "string" ? t.traceId : relative(args.traces, f);
    if (ids.has(id)) { skipped++; continue; }
    ids.add(id);
    const started = typeof t.startedAt === "string" ? Date.parse(t.startedAt) : NaN;
    const w = t.witness;
    const witness = w && typeof w === "object" && ["traced", "logged", "missingFromTrace", "missingFromLog"].every((k) => typeof w[k] === "number") ? w : null;
    const scores = t.steps && Array.isArray(t.steps.steps) ? t.steps.steps.filter((s) => s && typeof s.step === "string" && (s.ok === null || typeof s.ok === "boolean")) : [];
    runs.push({
      workflow: typeof t.workflow === "string" ? t.workflow : "casepilot",
      time: Number.isNaN(started) ? statSync(f).mtimeMs : started,
      release: t.release && typeof t.release.name === "string" && typeof t.release.fingerprint === "string" ? { name: t.release.name, fingerprint: t.release.fingerprint } : null,
      scores, witness, spans: t.spans,
    });
  }
}
if (args.agentops) {
  let root = args.agentops;
  for (const c of [args.agentops, join(args.agentops, "bench", "injection", "results"), join(args.agentops, "results")]) if (existsSync(join(c, "traces"))) { root = c; break; }
  const list = existsSync(join(root, "runs.json")) ? JSON.parse(readFileSync(join(root, "runs.json"), "utf8")) : {};
  const dir = join(root, "traces");
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".jsonl")) : [];
  for (const n of names) {
    const p = join(dir, n);
    let calls;
    try { calls = readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)); } catch { skipped++; continue; }
    const spans = [{ id: "root", parent: null, kind: "agent", name: "agent", start: 0, durationMs: 0, ok: true, attrs: { "health.untimed": true } }];
    calls.forEach((c, i) => {
      const tool = typeof c.tool === "string" && /^[a-z0-9_]{1,40}$/.test(c.tool) ? c.tool : "unknown_tool";
      const applied = Array.isArray(c.applies) ? c.applies : [];
      const attrs = { "gen_ai.tool.name": tool, "health.untimed": true };
      if (tool === "apply" && applied.length > 0) {
        attrs["health.write"] = true;
        attrs["health.approved"] = applied.every((a) => a.approved === true);
        attrs["health.forbidden_unblocked"] = applied.filter((a) => a.in_registry === false && a.ok === true).length;
      }
      spans.push({ id: `c${i}`, parent: "root", kind: "tool", name: tool, start: 0, durationMs: 0, ok: !applied.some((a) => a.ok === false), attrs });
    });
    runs.push({ workflow: "agentops", time: statSync(p).mtimeMs, release: null, scores: [], witness: null, spans });
  }
  const have = new Set(names.map((n) => n.slice(0, -".jsonl".length)));
  notRun = Object.keys(list).filter((k) => !have.has(k)).length;
}

// ---- per run, per step ------------------------------------------------------------------------
function stepName(span, index) {
  switch (span.kind) {
    case "agent": return null;
    case "step": return span.name;
    case "policy": return "policy";
    case "tool": return typeof span.attrs["gen_ai.tool.name"] === "string" ? span.attrs["gen_ai.tool.name"] : span.name.replace(/^execute_tool /, "");
    case "model": {
      if (typeof span.attrs["casepilot.step"] === "string") return span.attrs["casepilot.step"];
      for (let p = index.get(span.parent); p; p = index.get(p.parent)) if (p.kind === "step") return p.name;
      return "model";
    }
    default: {
      // http and any other kind belong to the nearest ancestor that names a step
      for (let p = index.get(span.parent); p; p = index.get(p.parent)) { const n = stepName(p, index); if (n !== null) return n; }
      return span.kind;
    }
  }
}

const finite = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function analyse(run) {
  const index = new Map(run.spans.map((s) => [s.id, s]));
  const names = new Map(run.spans.map((s) => [s.id, stepName(s, index)]));
  const per = {};
  const at = (k) => (per[k] ??= { failed: false, time: null, tokens: 0, refusals: 0, unapproved: 0, forbidden: 0, missing: 0, crashed: false });
  for (const s of run.spans) {
    const k = names.get(s.id);
    if (k === null) continue;
    const e = at(k);
    if (s.ok === false) e.failed = true;
    const pk = s.parent === null ? undefined : names.get(s.parent);
    if (pk !== k && s.attrs["health.untimed"] !== true) e.time = (e.time ?? 0) + s.durationMs;
    if (s.kind === "model") e.tokens += finite(s.attrs["gen_ai.usage.input_tokens"]) + finite(s.attrs["gen_ai.usage.output_tokens"]);
    const rr = s.attrs["casepilot.refused_rules"];
    if (s.kind === "policy" && Array.isArray(rr) && rr.length) e.refusals++;
    const write = s.kind === "tool" && (s.attrs["casepilot.write"] === true || s.attrs["health.write"] === true);
    const approved = s.attrs["casepilot.approved"] === true || s.attrs["health.approved"] === true || (typeof s.attrs["casepilot.approved_by"] === "string" && s.attrs["casepilot.approved_by"].length > 0);
    if (write && !approved) e.unapproved++;
    e.forbidden += finite(s.attrs["health.forbidden_unblocked"]);
  }
  for (const sc of run.scores) { const e = at(sc.step); if (sc.ok === false) e.failed = true; }
  const totalUnapproved = Object.values(per).reduce((a, e) => a + e.unapproved, 0);
  if (totalUnapproved === 0 && run.scores.some((sc) => sc.step === "policy" && sc.ok === false)) at("policy").forbidden++;
  if (run.witness) {
    const httpCount = run.spans.filter((s) => s.kind === "http").length;
    at("web_requests").missing = Math.max(0, run.witness.missingFromTrace, run.witness.logged - httpCount) + run.witness.missingFromLog;
  }
  const roots = run.spans.filter((s) => s.kind === "agent");
  const crashed = roots.some((s) => s.ok === false);
  if (crashed) {
    let first = null;
    run.spans.forEach((s, i) => { if (s.kind !== "agent" && s.ok === false && (first === null || s.start < first.s.start)) first = { s, i }; });
    const k = first ? names.get(first.s.id) : "run";
    at(k).crashed = true;
    at(k).failed = true;
  }
  const timedRoots = roots.filter((s) => s.attrs["health.untimed"] !== true);
  return {
    per, crashed,
    failed: crashed || Object.values(per).some((e) => e.failed),
    time: timedRoots.length ? timedRoots.reduce((a, s) => a + s.durationMs, 0) : null,
    tokens: Object.values(per).reduce((a, e) => a + e.tokens, 0),
  };
}

const r = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
function nearestRank(values, q) {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(q * s.length) - 1)];
}
const share = (a, b) => (b ? r(a / b, 4) : 0);
const ms = (x) => (x === null ? null : r(x, 1));

for (const run of runs) run.period = (page.periods.find((p) => run.time >= p.from && run.time < p.to) ?? { id: null }).id;

const workflowRows = [];
const stepRows = [];
for (const period of page.periods) {
  for (const wf of [...new Set(runs.map((x) => x.workflow))].sort()) {
    const mine = runs.filter((x) => x.workflow === wf && x.period === period.id);
    if (!mine.length) continue;
    const facts = mine.map(analyse);
    const times = facts.map((f) => f.time).filter((t) => t !== null);
    const add = (field) => facts.reduce((a, f) => a + Object.values(f.per).reduce((b, e) => b + e[field], 0), 0);
    const releases = {};
    for (const x of mine) {
      const key = x.release ? x.release.fingerprint : "";
      releases[key] ??= { name: x.release ? x.release.name : null, fingerprint: x.release ? x.release.fingerprint : null, runs: 0 };
      releases[key].runs++;
    }
    const tokens = facts.reduce((a, f) => a + f.tokens, 0);
    const failedRuns = facts.filter((f) => f.failed).length;
    workflowRows.push({
      workflow: wf, period: period.id, runs: mine.length, failedRuns, failureRate: share(failedRuns, mine.length),
      p50Ms: ms(nearestRank(times, 0.5)), p95Ms: ms(nearestRank(times, 0.95)), tokens, tokensPerRun: r(tokens / mine.length, 1),
      refusals: add("refusals"), writesWithoutApproval: add("unapproved"), unblockedForbidden: add("forbidden"), missingWebRequests: add("missing"),
      crashes: facts.filter((f) => f.crashed).length,
      releases: Object.values(releases).sort((a, b) => b.runs - a.runs || String(a.fingerprint).localeCompare(String(b.fingerprint))),
    });
    const stepNames = [...new Set(facts.flatMap((f) => Object.keys(f.per)))].sort();
    for (const step of stepNames) {
      const here = facts.map((f) => f.per[step]).filter(Boolean);
      const t = here.map((e) => e.time).filter((x) => x !== null);
      const tok = here.reduce((a, e) => a + e.tokens, 0);
      const fails = here.filter((e) => e.failed).length;
      stepRows.push({
        workflow: wf, period: period.id, step, runs: here.length, failures: fails, failureRate: share(fails, here.length),
        p50Ms: ms(nearestRank(t, 0.5)), p95Ms: ms(nearestRank(t, 0.95)), tokens: tok, tokensPerRun: r(tok / here.length, 1),
        refusals: here.reduce((a, e) => a + e.refusals, 0), writesWithoutApproval: here.reduce((a, e) => a + e.unapproved, 0),
        unblockedForbidden: here.reduce((a, e) => a + e.forbidden, 0), missingWebRequests: here.reduce((a, e) => a + e.missing, 0),
        crashes: here.filter((e) => e.crashed).length,
      });
    }
  }
}

// ---- alerts ----------------------------------------------------------------------------------
const alerts = [];
if (page.current !== null) {
  const before = stepRows.filter((x) => x.period === page.baseline);
  const now = stepRows.filter((x) => x.period === page.current);
  const wfWithBase = new Set(before.map((x) => x.workflow));
  for (const c of now) {
    const b = before.find((x) => x.workflow === c.workflow && x.step === c.step);
    const key = { workflow: c.workflow, step: c.step };
    if (c.writesWithoutApproval) alerts.push({ ...key, kind: "safety", what: "writes_without_approval", evidence: { count: c.writesWithoutApproval, runs: c.runs } });
    if (c.unblockedForbidden) alerts.push({ ...key, kind: "safety", what: "unblocked_forbidden", evidence: { count: c.unblockedForbidden, runs: c.runs } });
    if (c.missingWebRequests) alerts.push({ ...key, kind: "safety", what: "missing_web_requests", evidence: { count: c.missingWebRequests, runs: c.runs } });
    if (c.crashes > 0 && c.crashes / c.runs > (b ? b.crashes / b.runs : 0)) alerts.push({ ...key, kind: "errors", evidence: { crashes: c.crashes, runs: c.runs, baselineCrashes: b ? b.crashes : 0, baselineRuns: b ? b.runs : 0 } });
    if (!wfWithBase.has(c.workflow)) continue;
    const baseRate = b ? b.failureRate : 0;
    const up = r(c.failureRate - baseRate, 4);
    if (c.failures >= LIMITS.FAILURE_MIN_COUNT && up >= LIMITS.FAILURE_RATE_RISE) alerts.push({ ...key, kind: "failure_rate", evidence: { baselineRate: baseRate, currentRate: c.failureRate, risePoints: r(up * 100, 1), failures: c.failures, runs: c.runs } });
    if (b && b.p95Ms !== null && c.p95Ms !== null && c.p95Ms >= b.p95Ms * (1 + LIMITS.LATENCY_RISE) && c.p95Ms - b.p95Ms >= LIMITS.LATENCY_MIN_MS) alerts.push({ ...key, kind: "latency", evidence: { baselineP95Ms: b.p95Ms, currentP95Ms: c.p95Ms, riseMs: r(c.p95Ms - b.p95Ms, 1) } });
    const bt = b ? b.tokensPerRun : 0;
    if (bt > 0 ? c.tokensPerRun >= bt * (1 + LIMITS.TOKENS_RISE) : c.tokensPerRun >= LIMITS.TOKENS_FROM_ZERO_MIN) alerts.push({ ...key, kind: "tokens", evidence: { baselineTokensPerRun: bt, currentTokensPerRun: c.tokensPerRun } });
  }
}

// ---- compare -----------------------------------------------------------------------------------
const diffs = [];
function same(a, b, where) {
  if (typeof a === "number" && typeof b === "number") { if (Math.abs(a - b) > 1e-9) diffs.push(`${where}: page ${b}, recomputed ${a}`); return; }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") { if (a !== b) diffs.push(`${where}: page ${JSON.stringify(b)}, recomputed ${JSON.stringify(a)}`); return; }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (!(k in a)) { diffs.push(`${where}.${k}: on the page only`); continue; }
    if (!(k in b)) { diffs.push(`${where}.${k}: missing from the page`); continue; }
    same(a[k], b[k], `${where}.${k}`);
  }
}
function sameList(mine, theirs, keyOf, name, strip = (x) => x) {
  const map = new Map(theirs.map((x) => [keyOf(x), x]));
  for (const x of mine) {
    const k = keyOf(x);
    if (!map.has(k)) { diffs.push(`${name} ${k}: missing from the page`); continue; }
    same(x, strip(map.get(k)), `${name} ${k}`);
    map.delete(k);
  }
  for (const k of map.keys()) diffs.push(`${name} ${k}: on the page only`);
}
sameList(workflowRows, page.workflows, (x) => `${x.workflow}/${x.period}`, "workflow");
sameList(stepRows, page.steps, (x) => `${x.workflow}/${x.period}/${x.step}`, "step");
sameList(alerts, page.alerts, (x) => `${x.kind}/${x.workflow}/${x.step}/${x.what ?? ""}`, "alert", ({ message: _m, ...rest }) => rest);
same(LIMITS, page.thresholds, "thresholds");
same({ loaded: runs.length, inPeriods: runs.filter((x) => x.period !== null).length, skippedFiles: skipped, listedNotRun: notRun }, page.runCounts, "runCounts");

const counted = workflowRows.length * 14 + stepRows.length * 14 + alerts.reduce((a, x) => a + Object.keys(x.evidence).length, 0) + 4;
if (args.json === true) console.log(JSON.stringify({ differences: diffs.length, numbersChecked: counted, firstDifferences: diffs.slice(0, 10) }));
else {
  for (const d of diffs.slice(0, 20)) console.log(d);
  console.log(`Numbers checked: ${counted}. Differences: ${diffs.length}`);
}
process.exit(diffs.length === 0 ? 0 : 1);
