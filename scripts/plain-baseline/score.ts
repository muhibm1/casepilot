// Scores a plain-model baseline run (src/evals/plain.ts) and prints the summary.
//
//   npx tsx scripts/plain-baseline/score.ts --runs <out> --expected evals/fresh9/expected.json --label "plain Opus" --write evals/results/baseline/<name>
import { readFileSync, writeFileSync } from "node:fs";
import { REPO_ROOT } from "../../src/salesforce/index.js";
import { defaultPolicyPath, loadPolicy } from "../../src/policy.js";
import { scorePlainRuns } from "../../src/evals/plain.js";
import type { Expected } from "../../src/evals/score.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const runs = arg("runs");
const expectedPath = arg("expected");
if (!runs || !expectedPath) throw new Error("Usage: score.ts --runs <dir> --expected <file> [--label <text>] [--write <path without extension>]");
const expected = JSON.parse(readFileSync(expectedPath, "utf8")) as Record<string, Expected>;
const result = scorePlainRuns(runs, expected, loadPolicy(defaultPolicyPath(REPO_ROOT)), arg("label") ?? "plain model");
console.log(result.markdown.split("## Per case")[0]);
const write = arg("write");
if (write) {
  writeFileSync(`${write}.md`, result.markdown);
  writeFileSync(`${write}.json`, JSON.stringify({ ...result, markdown: undefined }, null, 2));
}
