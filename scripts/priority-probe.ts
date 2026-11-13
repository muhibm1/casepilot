// Triage-only priority probe: runs the model's triage step (no drafting) on a labelled case set and reports
// the priority score per hash split. Faster than the full eval, used while tuning the priority table.
// Usage: tsx scripts/priority-probe.ts --set fresh3 --split tuning|test|all [--runs 1] [--out file.json]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { FIXTURE_DIR, REPO_ROOT } from "../src/salesforce/index.js";
import { FixtureClient, loadFixtureData } from "../src/salesforce/fixture.js";
import { gatherContext } from "../src/agent/context.js";
import { CommandLineModel } from "../src/agent/command-line.js";
import { PRIORITIES } from "../src/agent/model.js";

const { values } = parseArgs({ options: { set: { type: "string" }, split: { type: "string" }, runs: { type: "string" }, out: { type: "string" }, only: { type: "string" } } });
const set = values.set ?? "fresh3";
const which = values.split ?? "all";
const runs = Number(values.runs ?? "1");
const dir = set === "main" ? join(REPO_ROOT, "evals") : join(REPO_ROOT, "evals", set);
const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8")) as Record<string, { priority: string }>;
const data = loadFixtureData(FIXTURE_DIR);
if (set !== "main") data.cases.push(...(JSON.parse(readFileSync(join(dir, "cases.json"), "utf8")) as typeof data.cases));
const sf = new FixtureClient(data);
const { createHash } = await import("node:crypto");
const isTest = (n: string) => (set === "main" ? "0123" : "01234567").includes(createHash("sha256").update(n).digest("hex")[0]!);
let numbers = Object.keys(expected).filter((k) => !k.startsWith("_")).sort();
if (which === "test") numbers = numbers.filter(isTest);
if (which === "tuning") numbers = numbers.filter((n) => !isTest(n));
if (values.only) numbers = numbers.filter((n) => values.only!.split(",").includes(n));

const model = new CommandLineModel();
const rows: Array<{ case: string; want: string; got: string[]; facts?: unknown[]; test: boolean }> = [];
for (const n of numbers) {
  const c = await sf.getCaseByNumber(n);
  if (!c) throw new Error(`No case ${n}`);
  const ctx = await gatherContext(sf, c);
  const got: string[] = [];
  const facts: unknown[] = [];
  for (let i = 0; i < runs; i++) {
    try {
      const t = await model.triage(ctx);
      got.push(t.priority);
      facts.push((t as { priority_facts?: unknown }).priority_facts ?? null);
    } catch (e) {
      got.push("error");
      facts.push(String(e));
    }
  }
  rows.push({ case: n, want: expected[n]!.priority, got, facts, test: isTest(n) });
  process.stderr.write(".");
}
process.stderr.write("\n");
const score = (r: typeof rows) => {
  const total = r.reduce((a, x) => a + x.got.length, 0);
  const exact = r.reduce((a, x) => a + x.got.filter((g) => g === x.want).length, 0);
  const one = r.reduce((a, x) => a + x.got.filter((g) => g !== "error" && Math.abs(PRIORITIES.indexOf(g as never) - PRIORITIES.indexOf(x.want as never)) <= 1).length, 0);
  return { n: total, exact, within_one: one, pct: Math.round((100 * exact) / Math.max(total, 1)) };
};
console.log(JSON.stringify({ set, split: which, runs, all: score(rows), tuning: score(rows.filter((r) => !r.test)), test: score(rows.filter((r) => r.test)) }));
if (values.out) {
  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, JSON.stringify(rows, null, 2));
}
