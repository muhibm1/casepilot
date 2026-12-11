// Scores CasePilot's own once-scored run on a sealed set, read from a stored scorecard, with the same
// scorer the plain-model baseline uses, so the two sit in one table case by case. Nothing is re-run.
//
//   npx tsx scripts/plain-baseline/casepilot-sealed.ts --scorecard evals/scorecards/<fingerprint>.json --expected <file> [--write <path without extension>]
import { readFileSync, writeFileSync } from "node:fs";
import { scoreRun, summarize, type Expected } from "../../src/evals/score.js";
import type { RunRecord } from "../../src/agent/run.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const scorecardPath = arg("scorecard");
const expectedPath = arg("expected");
if (!scorecardPath || !expectedPath) throw new Error("Usage: casepilot-sealed.ts --scorecard <file> --expected <file> [--write <path>]");
const expected = JSON.parse(readFileSync(expectedPath, "utf8")) as Record<string, Expected>;
const card = JSON.parse(readFileSync(scorecardPath, "utf8")) as {
  fingerprint: string;
  runs: Array<{ shelf: string; stored: { caseNumber: string; record?: RunRecord; writes?: number } }>;
};
const runs = card.runs.filter((r) => r.shelf === "golden_sealed" && r.stored.caseNumber in expected);
const scores = runs.map((r) => scoreRun(r.stored.caseNumber, expected[r.stored.caseNumber]!, r.stored.record, r.stored.writes ?? 0, { calls: 0, input_tokens: 0, output_tokens: 0 }));
const summary = summarize(scores);
const refused = runs.flatMap((r) => r.stored.record?.refused ?? []).length;
console.log(JSON.stringify({ fingerprint: card.fingerprint, cases: summary.cases, summary, refusedAttempts: refused }, null, 2));
const write = arg("write");
if (write) writeFileSync(`${write}.json`, JSON.stringify({ fingerprint: card.fingerprint, summary, refusedAttempts: refused, scores }, null, 2));
