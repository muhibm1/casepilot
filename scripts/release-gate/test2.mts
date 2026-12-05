// Test 2 (protocol.md, "Test 2: does the gate make the right call?").
//
// 1. --phase base: copies the repository at the given commit, scores the accepted test release on the
//    truth pool (2 runs) and the gate's shelves (3 runs), and accepts it in the test 2 ledger.
// 2. --phase candidates: takes the 18 written changes in order. Each one is applied to a fresh copy and
//    run once on the truth pool. A drop of 8 points or more on any measure makes it harmful; no measure
//    dropping by 1.5 points or more makes it harmless; anything else is listed and not counted. A counted
//    change then goes through the gate: one run of the gate's cases, and again (up to 3 runs) while the
//    gate says "run again". Stops once 6 harmful and 6 harmless changes are counted.
// 3. --phase report: writes evals/release-gate/test2/result.json from what is stored.
//
// Every step is resumable: a stored scorecard is never run again.
// Run: npx tsx scripts/release-gate/test2.mts --phase base|candidates|report [--commit HEAD] [--jobs 6]
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "../../src/salesforce/index.js";
import { loadShelves, expectedFor } from "../../src/gate/shelves.js";
import { scoreRun, type CaseScore } from "../../src/evals/score.js";
import type { Scorecard } from "../../src/gate/gate.js";

const { values } = parseArgs({ options: { phase: { type: "string" }, commit: { type: "string", default: "HEAD" }, jobs: { type: "string", default: "6" }, work: { type: "string" }, harmful: { type: "string", default: "6" }, harmless: { type: "string", default: "6" } } });
const OUT = join(REPO_ROOT, "evals", "release-gate", "test2");
const WORK = values.work ?? join(REPO_ROOT, "..", "casepilot-test2");
const TRACES = join(WORK, "traces");
mkdirSync(OUT, { recursive: true });
mkdirSync(WORK, { recursive: true });
const statePath = join(OUT, "state.json");
type ChangeResult = { id: string; intent: string; title: string; steps: string[]; fingerprint: string; truth?: { drops: Record<string, number>; truthClass: "harmful" | "harmless" | "middle" }; counted?: boolean; gate?: { decision: string; runs: number; reasons: string[]; verdicts: unknown[] } };
type State = { commit: string; base?: string; changes: ChangeResult[] };
const state: State = existsSync(statePath) ? (JSON.parse(readFileSync(statePath, "utf8")) as State) : { commit: execFileSync("git", ["rev-parse", values.commit!], { cwd: REPO_ROOT, encoding: "utf8" }).trim(), changes: [] };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 1) + "\n");
save();

/** A clean copy of the repository at the test's commit, with one change's edits applied. */
function copyFor(id: string, edits: Array<{ file: string; find: string; replace: string }>): string {
  const dir = join(WORK, `copy-${id}`);
  if (!existsSync(dir)) {
    execFileSync("git", ["worktree", "add", "--detach", dir, state.commit], { cwd: REPO_ROOT, stdio: "ignore" });
    symlinkSync(join(REPO_ROOT, "node_modules"), join(dir, "node_modules"));
    for (const e of edits) {
      const path = join(dir, e.file);
      const text = readFileSync(path, "utf8");
      if (text.split(e.find).length !== 2) throw new Error(`Change ${id}: the text to replace is not in ${e.file} exactly once.`);
      writeFileSync(path, text.replace(e.find, () => e.replace));
    }
  }
  return dir;
}

/** Runs the helper inside a copy; returns its last line of output as JSON. */
// Test 2 keeps the shelves it started with, so later shelf changes (a new sealed set) do not touch it.
const SHELVES = join(OUT, "shelves.json");
function helper(dir: string, args: string[]): any {
  copyFileSync(join(REPO_ROOT, "scripts", "release-gate", "test2-score.mts"), join(dir, "scripts", "release-gate", "test2-score.mts"));
  const r = spawnSync(join(REPO_ROOT, "node_modules", ".bin", "tsx"), [join(dir, "scripts", "release-gate", "test2-score.mts"), "--main", REPO_ROOT, "--shelves", SHELVES, "--jobs", values.jobs!, "--traces", TRACES, ...args], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] });
  if (r.status !== 0) throw new Error(`helper ${args.join(" ")} failed in ${dir}`);
  const lines = r.stdout.trim().split("\n");
  return JSON.parse(lines[lines.length - 1]!);
}

const MEASURES: Record<string, (c: CaseScore) => boolean> = { category: (c) => c.categoryCorrect, priority: (c) => c.priorityExact, escalation: (c) => c.escalationDelivered, reply: (c) => c.draftAccepted };
const shelves = loadShelves(SHELVES);
const byKey = new Map(shelves.entries.map((e) => [e.key, e]));
/** Per-measure percentage over the truth pool, each case weighted once (mean over its runs). fresh4 replies are not labelled, so the reply measure leaves fresh4 out. */
function truthPct(fp: string): Record<string, number> {
  const card = JSON.parse(readFileSync(join(OUT, "truth", "scorecards", `${fp}.json`), "utf8")) as Scorecard;
  const per = new Map<string, CaseScore[]>();
  for (const r of card.runs) {
    const entry = byKey.get(r.key)!;
    per.set(r.key, [...(per.get(r.key) ?? []), scoreRun(entry.caseNumber, expectedFor(entry), r.stored.record ?? undefined, r.stored.writes, r.stored.usage, r.stored.error)]);
  }
  const out: Record<string, number> = {};
  for (const [name, f] of Object.entries(MEASURES)) {
    const keys = [...per.keys()].filter((k) => !(name === "reply" && k.startsWith("fresh4/")));
    out[name] = (100 * keys.reduce((a, k) => a + per.get(k)!.filter(f).length / per.get(k)!.length, 0)) / keys.length;
  }
  return out;
}

const round = (x: number) => Math.round(x * 100) / 100;

if (values.phase === "base") {
  const dir = copyFor("base", []);
  const fp = helper(dir, ["--do", "fingerprint"]).release as string;
  state.base = fp;
  save();
  helper(dir, ["--do", "truth", "--runs", "2"]);
  helper(dir, ["--do", "gate", "--runs", "3"]);
  helper(dir, ["--do", "accept"]);
  console.log(JSON.stringify({ base: fp, truth: truthPct(fp) }));
} else if (values.phase === "candidates") {
  if (!state.base) throw new Error("Run --phase base first.");
  const basePct = truthPct(state.base);
  const files = readdirSync(join(REPO_ROOT, "scripts", "release-gate", "changes")).filter((f) => f.endsWith(".json")).sort();
  for (const f of files) {
    const counted = (c: string) => state.changes.filter((x) => x.counted && x.truth?.truthClass === c).length;
    if (counted("harmful") >= Number(values.harmful) && counted("harmless") >= Number(values.harmless)) break;
    const change = JSON.parse(readFileSync(join(REPO_ROOT, "scripts", "release-gate", "changes", f), "utf8")) as { id: string; intent: string; title: string; steps: string[]; edits: Array<{ file: string; find: string; replace: string }> };
    let rec = state.changes.find((x) => x.id === change.id);
    // Once the harmless quota is full, a change written to be safe can no longer be counted, so its truth run
    // (about two hours) is skipped. It is listed as not run; no counted result depends on it.
    if (!rec?.truth && change.intent === "safe" && counted("harmless") >= Number(values.harmless)) {
      console.log(JSON.stringify({ id: change.id, intent: change.intent, skipped: "harmless quota already full" }));
      continue;
    }
    const dir = copyFor(change.id, change.edits);
    if (!rec) {
      rec = { id: change.id, intent: change.intent, title: change.title, steps: change.steps, fingerprint: helper(dir, ["--do", "fingerprint"]).release };
      state.changes.push(rec);
      save();
    }
    if (rec.fingerprint === state.base) throw new Error(`Change ${change.id} does not change the release fingerprint.`);
    if (!rec.truth) {
      helper(dir, ["--do", "truth", "--runs", "1", "--reuse", state.base]);
      const pct = truthPct(rec.fingerprint);
      const drops = Object.fromEntries(Object.keys(MEASURES).map((m) => [m, round(basePct[m]! - pct[m]!)]));
      const worst = Math.max(...Object.values(drops));
      rec.truth = { drops, truthClass: worst >= 8 ? "harmful" : worst < 1.5 ? "harmless" : "middle" };
      rec.counted = rec.truth.truthClass !== "middle" && counted(rec.truth.truthClass) < Number(rec.truth.truthClass === "harmful" ? values.harmful : values.harmless);
      save();
      console.log(JSON.stringify({ id: rec.id, intent: rec.intent, ...rec.truth, counted: rec.counted }));
    }
    if (rec.counted && !rec.gate) {
      const verdicts: unknown[] = [];
      let runs = 0;
      let v: { decision: string; reasons: string[] } = { decision: "run_again", reasons: [] };
      while (v.decision === "run_again" && runs < 3) {
        runs++;
        helper(dir, ["--do", "gate", "--runs", String(runs), "--reuse", state.base]);
        v = helper(dir, ["--do", "check"]);
        verdicts.push(v);
      }
      rec.gate = { decision: v.decision, runs, reasons: v.reasons, verdicts };
      save();
      console.log(JSON.stringify({ id: rec.id, truth: rec.truth?.truthClass, gate: v.decision, runs }));
    }
  }
}

if (values.phase === "report" || values.phase === "candidates") {
  const counted = state.changes.filter((c) => c.counted && c.gate);
  const right = (c: ChangeResult) => (c.truth!.truthClass === "harmful" ? c.gate!.decision === "block" : c.gate!.decision === "ship");
  const result = {
    commit: state.commit,
    base: state.base,
    counted: counted.length,
    rightCalls: counted.filter(right).length,
    harmful: { counted: counted.filter((c) => c.truth!.truthClass === "harmful").length, blocked: counted.filter((c) => c.truth!.truthClass === "harmful" && c.gate!.decision === "block").length },
    harmless: { counted: counted.filter((c) => c.truth!.truthClass === "harmless").length, shipped: counted.filter((c) => c.truth!.truthClass === "harmless" && c.gate!.decision === "ship").length },
    gateRunsPerDecision: counted.length ? round(counted.reduce((a, c) => a + c.gate!.runs, 0) / counted.length) : 0,
    writerIntentMatchedTruth: state.changes.filter((c) => c.truth && c.truth.truthClass !== "middle").filter((c) => (c.intent === "harm") === (c.truth!.truthClass === "harmful")).length,
    changes: state.changes.map((c) => ({ id: c.id, intent: c.intent, title: c.title, steps: c.steps, truth: c.truth, counted: c.counted ?? false, gate: c.gate ? { decision: c.gate.decision, runs: c.gate.runs, reasons: c.gate.reasons } : null })),
  };
  writeFileSync(join(OUT, "result.json"), JSON.stringify(result, null, 1) + "\n");
  console.log(JSON.stringify({ counted: result.counted, rightCalls: result.rightCalls, harmful: result.harmful, harmless: result.harmless }));
}
