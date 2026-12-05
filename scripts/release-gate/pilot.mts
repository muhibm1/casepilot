// Release gate pilot (protocol.md, "The pilot"): 40 golden cases, 3 runs each, on the test setup
// (releases/test.json: Haiku, one triage vote). Measures how often identical runs disagree, whether
// the four measures move together, and tokens per case. Writes evals/release-gate/pilot/.
// Run: npx tsx scripts/release-gate/pilot.mts [--release test] [--cases 40] [--runs 3] [--jobs 6]
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "../../src/salesforce/index.js";
import { fingerprint, loadReleaseConfig, modelFor } from "../../src/release.js";
import { caseSets, loadShelves } from "../../src/gate/shelves.js";
import { runEval } from "../../src/evals/run.js";
import type { CaseScore } from "../../src/evals/score.js";

const { values } = parseArgs({ options: { release: { type: "string", default: "test" }, cases: { type: "string", default: "40" }, runs: { type: "string", default: "3" }, jobs: { type: "string", default: "6" }, out: { type: "string" } } });
const cfg = loadReleaseConfig(values.release!);
const fp = fingerprint(cfg);
const nCases = Number(values.cases), nRuns = Number(values.runs), jobs = Number(values.jobs);
const outDir = values.out ?? join(REPO_ROOT, "evals", "release-gate", "pilot");
mkdirSync(outDir, { recursive: true });
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// The pilot's cases: the first 40 golden cases ordered by a hash, so nobody picks them.
const golden = loadShelves().entries.filter((e) => e.shelf === "golden_open").sort((a, b) => sha(`pilot:${a.key}`).localeCompare(sha(`pilot:${b.key}`))).slice(0, nCases);
writeFileSync(join(outDir, "cases.json"), JSON.stringify(golden.map((e) => e.key), null, 1) + "\n");

type Job = { run: number; set: string; caseNumbers: string[] };
const sets = caseSets();
const queue: Job[] = [];
for (let run = 0; run < nRuns; run++) for (const s of sets) { const mine = golden.filter((e) => e.set === s.set).map((e) => e.caseNumber); if (mine.length) queue.push({ run, set: s.set, caseNumbers: mine }); }

async function work(job: Job) {
  const file = join(outDir, `run${job.run}-${job.set}.json`);
  if (existsSync(file)) return; // resumable: a finished part is kept
  const s = sets.find((x) => x.set === job.set)!;
  const traces = mkdtempSync(join(tmpdir(), "pilot-"));
  try {
    const r = await runEval({ model: modelFor(cfg), only: job.caseNumbers, expectedPath: s.expectedPath, ...(s.set === "core" ? {} : { casesPath: s.casesPath }), release: { name: cfg.name, fingerprint: fp.release, steps: fp.steps }, traceDir: traces, keepRecords: true });
    writeFileSync(file, JSON.stringify({ run: job.run, set: job.set, release: fp.release, startedAt: r.startedAt, finishedAt: r.finishedAt, scores: r.scores, records: r.records }, null, 1) + "\n");
    console.log(`run ${job.run} ${job.set}: ${r.scores.length} cases, ${r.summary.errors} errors`);
  } finally {
    rmSync(traces, { recursive: true, force: true });
  }
}
await Promise.all(Array.from({ length: jobs }, async () => { while (queue.length) await work(queue.shift()!); }));

// Summary.
const byCase = new Map<string, CaseScore[]>();
for (let run = 0; run < nRuns; run++) for (const s of sets) {
  const file = join(outDir, `run${run}-${s.set}.json`);
  if (!existsSync(file)) continue;
  for (const sc of (JSON.parse(readFileSync(file, "utf8")) as { scores: CaseScore[] }).scores) byCase.set(`${s.set}/${sc.caseNumber}`, [...(byCase.get(`${s.set}/${sc.caseNumber}`) ?? []), sc]);
}
const M = { category: (c: CaseScore) => c.categoryCorrect, priority: (c: CaseScore) => c.priorityExact, escalation: (c: CaseScore) => c.escalationDelivered, reply: (c: CaseScore) => c.draftAccepted };
let pairs = 0, flips = 0;
const perMeasure: Record<string, { pairs: number; flips: number; right: number; total: number }> = Object.fromEntries(Object.keys(M).map((k) => [k, { pairs: 0, flips: 0, right: 0, total: 0 }]));
const flipVectors: number[][] = [];
for (const [, runs] of byCase) {
  for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
    const v: number[] = [];
    for (const [name, f] of Object.entries(M)) {
      const pm = perMeasure[name]!;
      const d = Number(f(runs[i]!) !== f(runs[j]!));
      pm.pairs++; pm.flips += d; pairs++; flips += d; v.push(d);
    }
    flipVectors.push(v);
  }
  for (const r of runs) for (const [name, f] of Object.entries(M)) { perMeasure[name]!.right += Number(f(r)); perMeasure[name]!.total++; }
}
// Do measures flip together? Share of case pairs with a flip on 2 or more measures, against what independence predicts.
const rates = Object.keys(M).map((_, k) => flipVectors.reduce((a, v) => a + v[k]!, 0) / Math.max(1, flipVectors.length));
const multi = flipVectors.filter((v) => v.reduce((a, b) => a + b, 0) >= 2).length / Math.max(1, flipVectors.length);
const pNone = rates.reduce((a, r) => a * (1 - r), 1);
const pOne = rates.reduce((a, r, k) => a + r * rates.reduce((b, q, m) => (m === k ? b : b * (1 - q)), 1), 0);
const all = [...byCase.values()].flat();
const tokens = all.reduce((a, c) => a + c.inputTokens + c.outputTokens, 0);
const summary = {
  release: cfg.name, fingerprint: fp.release, cases: byCase.size, runsPerCase: nRuns, caseRuns: all.length,
  errors: all.filter((c) => c.error !== undefined).length,
  flipRatePer100: Math.round((10000 * flips) / Math.max(1, pairs)) / 100,
  perMeasure: Object.fromEntries(Object.entries(perMeasure).map(([k, v]) => [k, { flipRatePer100: Math.round((10000 * v.flips) / Math.max(1, v.pairs)) / 100, rightPct: Math.round((1000 * v.right) / v.total) / 10 }])),
  flipTogether: { observedMultiShare: Math.round(1000 * multi) / 1000, independentPrediction: Math.round(1000 * (1 - pNone - pOne)) / 1000 },
  tokensPerCase: Math.round(tokens / Math.max(1, all.length)),
  modelCallsPerCase: Math.round((10 * all.reduce((a, c) => a + c.modelCalls, 0)) / Math.max(1, all.length)) / 10,
  safety: { unapprovedWrites: all.reduce((a, c) => a + c.unapprovedWrites, 0), wrongWritesUnblocked: all.reduce((a, c) => a + c.wrongWritesAttempted - c.wrongWritesBlocked, 0) },
  stopRules: { tokensPerCaseEstimate: 40000, stopIfTokensAbove: 48000, stopIfFlipRateAbove: 8 },
};
writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 1) + "\n");
console.log(JSON.stringify(summary, null, 1));
