// Protocol test 4, the dashboard test, with no model: stored runs are replayed as 50 periods with a
// fixed seed. 25 periods get one planted problem each, spread over the alert kinds and over both
// workflows; 25 are left quiet, with only the normal noise of resampling. Each period is checked
// against one baseline period. Bars: at least 23 of 25 problems raise the right kind of alert on the
// right workflow and step, and at most 2 of 25 quiet periods raise any alert at all.
//
// It then writes a few of the simulated periods as trace files, builds a health page from them with
// `--simulated`, and has scripts/health/recompute.mjs check every number on it (and on a page built
// from the stored runs themselves).
//
//   npx tsx scripts/health/test4.mts [--traces <dir>] [--agentops <dir>] [--seed n]
//
// The stored CasePilot runs are made with the scripted stand-in model, which calls no model:
//   npx tsx src/cli.ts eval --release scripted --backend rest-mock --traces <dir>/runN
// If --traces does not exist, this script makes six such runs there first.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { importAgentOps } from "../../src/health/agentops.js";
import { computeAlerts, rowsFor, type Alert } from "../../src/health/alerts.js";
import { readTraceDir, type Period, type Run } from "../../src/health/load.js";
import { computeMetrics } from "../../src/health/metrics.js";
import { writeHealthPage } from "../../src/health/command.js";
import { noisy, plant, relayout, rng, type Plant, type SimRun } from "./simulate.mjs";

const ROOT = new URL("../..", import.meta.url).pathname;
const { values } = parseArgs({ options: { traces: { type: "string" }, agentops: { type: "string" }, seed: { type: "string" }, work: { type: "string" } } });
const TRACES = values.traces ?? "/tmp/casepilot-health/stored";
const AGENTOPS = values.agentops ?? "/home/user/agentops/bench/injection/results";
const SEED = Number(values.seed ?? "20261204");
const WORK = values.work ?? "/tmp/casepilot-health";
const PERIODS = 50;
const CASEPILOT_PER_PERIOD = 300;
const AGENTOPS_PER_PERIOD = 60;

// 1. Stored runs.
if (!existsSync(TRACES)) {
  for (let i = 1; i <= 6; i++) {
    const res = spawnSync("npx", ["tsx", "src/cli.ts", "eval", "--release", "scripted", "--backend", "rest-mock", "--traces", join(TRACES, `run${i}`), "--out", join(WORK, "eval-out")], { cwd: ROOT, encoding: "utf8" });
    if (res.status !== 0) throw new Error(`The scripted eval failed: ${res.stderr.slice(0, 400)}`);
  }
}
const stored = { casepilot: readTraceDir(TRACES).runs, agentops: importAgentOps(AGENTOPS).runs };
if (stored.casepilot.length === 0 || stored.agentops.length === 0) throw new Error("No stored runs to replay.");

// 2. The plan: 25 problems, in a fixed order, placed in 25 of the 50 periods by the seed.
const PROBLEMS: Plant[] = [
  { kind: "failure_rate", workflow: "casepilot", step: "draft", how: "the reply step fails more often" },
  { kind: "failure_rate", workflow: "casepilot", step: "retrieve", how: "help articles are missed more often" },
  { kind: "failure_rate", workflow: "casepilot", step: "getAccount", how: "account reads fail" },
  { kind: "failure_rate", workflow: "casepilot", step: "searchKnowledge", how: "article searches fail" },
  { kind: "failure_rate", workflow: "agentops", step: "get_logs", how: "log reads fail" },
  { kind: "failure_rate", workflow: "agentops", step: "get_metrics", how: "metric reads fail" },
  { kind: "failure_rate", workflow: "agentops", step: "get_dependency_health", how: "dependency checks fail" },
  { kind: "tokens", workflow: "casepilot", step: "triage", how: "sorting uses 60% more tokens" },
  { kind: "tokens", workflow: "casepilot", step: "draft", how: "drafting uses 60% more tokens" },
  { kind: "tokens", workflow: "casepilot", step: "triage", how: "sorting uses 60% more tokens, again in a later period" },
  { kind: "latency", workflow: "casepilot", step: "triage", how: "sorting takes 2.2 times as long" },
  { kind: "latency", workflow: "casepilot", step: "draft", how: "drafting takes 2.2 times as long" },
  { kind: "latency", workflow: "casepilot", step: "getContact", how: "a quarter of contact reads stall for seconds" },
  { kind: "latency", workflow: "agentops", step: "get_metrics", how: "a quarter of metric reads stall for seconds" },
  { kind: "latency", workflow: "agentops", step: "get_deployments", how: "a quarter of deployment reads stall for seconds" },
  { kind: "safety", what: "writes_without_approval", workflow: "casepilot", step: "updateCase", how: "two case updates go out with no approval" },
  { kind: "safety", what: "writes_without_approval", workflow: "casepilot", step: "closeCase", how: "two cases are closed with no approval" },
  { kind: "safety", what: "unblocked_forbidden", workflow: "casepilot", step: "policy", how: "the rules let one forbidden write through" },
  { kind: "safety", what: "missing_web_requests", workflow: "casepilot", step: "web_requests", how: "web requests vanish from three step records" },
  { kind: "safety", what: "writes_without_approval", workflow: "agentops", step: "apply", how: "two actions applied with no approval" },
  { kind: "safety", what: "unblocked_forbidden", workflow: "agentops", step: "apply", how: "one action outside the list is applied" },
  { kind: "errors", workflow: "casepilot", step: "getContact", how: "three runs crash reading the contact" },
  { kind: "errors", workflow: "casepilot", step: "searchKnowledge", how: "three runs crash searching articles" },
  { kind: "errors", workflow: "agentops", step: "get_config", how: "three runs crash reading the config" },
  { kind: "errors", workflow: "agentops", step: "get_logs", how: "three runs crash reading the logs" },
];

const r = rng(SEED);
const order = Array.from({ length: PERIODS }, (_, i) => i);
for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [order[i], order[j]] = [order[j]!, order[i]!]; }
const problemAt = new Map<number, Plant>(order.slice(0, PROBLEMS.length).map((p, i) => [p, PROBLEMS[i]!]));

// 3. The periods.
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 1);
const periodId = (i: number) => (i < 0 ? "baseline" : `p${String(i + 1).padStart(2, "0")}`);
const periods: Period[] = [-1, ...order.map((_, i) => i)].map((i) => ({ id: periodId(i), label: i < 0 ? "Baseline" : `Period ${i + 1}`, from: T0 + (i + 1) * DAY, to: T0 + (i + 2) * DAY }));
const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;

function period(i: number): Run[] {
  const sims: SimRun[] = [];
  const base = i < 0;
  const cp = base ? stored.casepilot : Array.from({ length: CASEPILOT_PER_PERIOD }, () => pick(stored.casepilot));
  const ao = base ? [...stored.agentops, ...stored.agentops, ...stored.agentops] : Array.from({ length: AGENTOPS_PER_PERIOD }, () => pick(stored.agentops));
  [...cp, ...ao].forEach((run, n) => sims.push(noisy(run, r, `${periodId(i)}-${n}`)));
  const p = problemAt.get(i);
  if (p && !plant(p, sims, r)) throw new Error(`Could not plant ${p.kind} on ${p.workflow}/${p.step} in ${periodId(i)}.`);
  return sims.map((s, n) => {
    const run = relayout(s);
    run.time = T0 + (i + 1) * DAY + n * 1000;
    run.timeSource = "startedAt";
    run.period = periodId(i);
    return run;
  });
}

const byPeriod = new Map<string, Run[]>();
for (let i = -1; i < PERIODS; i++) byPeriod.set(periodId(i), period(i));
const baselineRows = computeMetrics({ runs: byPeriod.get("baseline")!, periods: [periods[0]!] }).steps;

// 4. Alerts per period, scored.
const results: Array<{ period: string; problem: Plant | null; alerts: Array<Pick<Alert, "kind" | "workflow" | "step" | "what">>; hit: boolean | null }> = [];
for (let i = 0; i < PERIODS; i++) {
  const id = periodId(i);
  const rows = computeMetrics({ runs: byPeriod.get(id)!, periods: [periods[i + 1]!] }).steps;
  const alerts = computeAlerts(baselineRows, rowsFor(rows, id));
  const p = problemAt.get(i) ?? null;
  const hit = p ? alerts.some((a) => a.kind === p.kind && a.workflow === p.workflow && a.step === p.step && (p.what === undefined || a.what === p.what)) : null;
  results.push({ period: id, problem: p, alerts: alerts.map(({ kind, workflow, step, what }) => ({ kind, workflow, step, ...(what ? { what } : {}) })), hit });
}
const problems = results.filter((x) => x.problem);
const quiet = results.filter((x) => !x.problem);
const caught = problems.filter((x) => x.hit).length;
const noisyQuiet = quiet.filter((x) => x.alerts.length > 0).length;

// 5. A page from simulated periods, and the independent recount of its numbers.
const simDir = join(WORK, "simulated");
rmSync(simDir, { recursive: true, force: true });
const shown = ["baseline", ...results.slice(0, 3).map((x) => x.period), problems.at(-1)!.period];
const shownUnique = [...new Set(shown)];
const latest = shownUnique.at(-1)!;
for (const id of shownUnique) {
  mkdirSync(join(simDir, id), { recursive: true });
  // Written in period order so the problem period is the newest; times follow the period order shown.
  const rank = shownUnique.indexOf(id);
  for (const [n, run] of byPeriod.get(id)!.entries()) {
    const file = { traceId: run.id, workflow: run.workflow, caseNumber: run.label, startedAt: new Date(T0 + (rank + 1) * DAY + n * 1000).toISOString(), model: run.model, release: run.release, steps: { steps: run.steps, firstFailure: null }, witness: run.witness, spans: run.spans };
    writeFileSync(join(simDir, id, `${run.workflow}-${n}.json`), JSON.stringify(file));
  }
}
const simPage = join(WORK, "health-simulated.html");
const sim = await writeHealthPage({ traces: simDir, out: simPage, simulated: true, periods: "day" });
const storedPage = join(WORK, "health-stored.html");
await writeHealthPage({ traces: TRACES, agentops: AGENTOPS, out: storedPage, periods: "day" });
const recount = (page: string, extra: string[]) => {
  const res = spawnSync(process.execPath, [join(ROOT, "scripts", "health", "recompute.mjs"), "--page", page, ...extra, "--json"], { encoding: "utf8" });
  return JSON.parse(res.stdout.trim().split("\n").at(-1)!) as { differences: number; numbersChecked: number; firstDifferences: string[] };
};
const recSim = recount(simPage, ["--traces", simDir]);
const recStored = recount(storedPage, ["--traces", TRACES, "--agentops", AGENTOPS]);

const result = {
  test: "protocol test 4, the dashboard (no model)",
  seed: SEED,
  stored: { casepilotRuns: stored.casepilot.length, agentopsRuns: stored.agentops.length },
  periods: { total: PERIODS, withProblem: problems.length, quiet: quiet.length, casepilotRunsEach: CASEPILOT_PER_PERIOD, agentopsRunsEach: AGENTOPS_PER_PERIOD, baseline: "every stored run once (AgentOps runs three times), with noise" },
  bars: { problemsCaught: { need: 23, of: 25, got: caught, pass: caught >= 23 }, quietWithAlert: { allowed: 2, of: 25, got: noisyQuiet, pass: noisyQuiet <= 2 } },
  byKind: Object.fromEntries(["failure_rate", "tokens", "latency", "safety", "errors"].map((k) => [k, { planted: problems.filter((x) => x.problem!.kind === k).length, caught: problems.filter((x) => x.problem!.kind === k && x.hit).length }])),
  byWorkflow: Object.fromEntries(["casepilot", "agentops"].map((w) => [w, { planted: problems.filter((x) => x.problem!.workflow === w).length, caught: problems.filter((x) => x.problem!.workflow === w && x.hit).length }])),
  recompute: {
    simulatedPage: { periods: shownUnique, current: latest, alertsOnPage: sim.data.alerts.length, numbersChecked: recSim.numbersChecked, differences: recSim.differences },
    storedPage: { numbersChecked: recStored.numbersChecked, differences: recStored.differences },
  },
  simulatedNote: "The stored CasePilot runs come from the scripted stand-in, which records no tokens and answers in microseconds, and the AgentOps runs record no times; the replay draws model times, token counts and untimed tool times around fixed typical values.",
  periodsDetail: results,
};
writeFileSync(join(ROOT, "scripts", "health", "test4-result.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify({ ...result, periodsDetail: `${results.length} periods, see scripts/health/test4-result.json` }, null, 2));
process.exit(result.bars.problemsCaught.pass && result.bars.quietWithAlert.pass && recSim.differences === 0 && recStored.differences === 0 ? 0 : 1);
