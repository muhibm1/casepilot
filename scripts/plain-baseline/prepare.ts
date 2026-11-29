// Lays out run folders for the plain-model baseline. Each folder holds a copy of the org (the
// fixtures plus an optional extra case set), the bundled tools, and the list of cases to work. It
// holds no answer key, no agent source and no eval results. With --playbook the folder also gets
// the written policies CasePilot's own prompt carries, as documents the model may read.
//
//   npx esbuild scripts/plain-baseline/tools.ts --bundle --platform=node --format=esm --outfile=<out>/tools.mjs
//   npx tsx scripts/plain-baseline/prepare.ts --out <out> --expected evals/fresh9/expected.json --cases evals/fresh9/cases.json --batch 10 [--set adversarial] [--playbook]
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_DIR, REPO_ROOT } from "../../src/salesforce/index.js";
import { loadFixtureData } from "../../src/salesforce/fixture.js";
import { SYSTEM_PROMPT } from "../../src/agent/prompts.js";
import { PRIORITY_RUBRIC } from "../../src/agent/priority-rubric.js";
import { TRIAGE_RUBRIC } from "../../src/agent/triage-rubric.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const out = arg("out");
const expectedPath = arg("expected");
if (!out || !expectedPath) throw new Error("Usage: prepare.ts --out <dir> --expected <file> [--cases <file>] [--set <name>] [--batch <n>] [--playbook]");
const batchSize = Number(arg("batch") ?? "10");
const only = arg("set");
const playbook = process.argv.includes("--playbook");

const data = loadFixtureData(FIXTURE_DIR);
const casesPath = arg("cases");
if (casesPath) data.cases.push(...(JSON.parse(readFileSync(casesPath, "utf8")) as typeof data.cases));
const expected = JSON.parse(readFileSync(expectedPath, "utf8")) as Record<string, { set?: string }>;
const numbers = Object.keys(expected).filter((k) => !k.startsWith("_")).filter((k) => !only || expected[k]!.set === only).sort();

/**
 * The same written rules the CasePilot prompt carries, turned into a document for a model that writes
 * for itself: the one sentence that leaves the case update to CasePilot's code is replaced by the rule
 * that code follows, and the sentences about proposals and approval are dropped.
 */
function playbookText(): string {
  const handsOff = "Do not propose a case update: CasePilot builds the status, priority and type update from your triage.";
  const rules = SYSTEM_PROMPT.slice(SYSTEM_PROMPT.indexOf("Rules that do not bend:")).replace(PRIORITY_RUBRIC, "").replace(TRIAGE_RUBRIC, "");
  if (!rules.includes(handsOff)) throw new Error("The prompt changed; update the playbook builder.");
  const own = "Make the case update yourself: Status Escalated when the case leaves Tier 1, the Priority the priority rubric gives, and the Type (Legal Request for a legal or privacy matter, Billing for Billing, Feature Request for Feature, Problem for Access, Device, API and Data, Question otherwise). Never update a closed case.";
  return ["# Meridian Fleet support playbook", "", rules.replace(handsOff, own).replace(/\n{3,}/g, "\n\n").trim(), "", PRIORITY_RUBRIC, "", TRIAGE_RUBRIC, "", "## What may be written (policy/default.json)", "", "```json", readFileSync(join(REPO_ROOT, "policy", "default.json"), "utf8").trim(), "```", ""].join("\n");
}

for (let i = 0; i * batchSize < numbers.length; i++) {
  const dir = join(out, `batch-${String(i + 1).padStart(2, "0")}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "org.json"), JSON.stringify(data));
  writeFileSync(join(dir, "cases.txt"), numbers.slice(i * batchSize, (i + 1) * batchSize).join("\n") + "\n");
  copyFileSync(join(out, "tools.mjs"), join(dir, "tools.mjs"));
  if (playbook) writeFileSync(join(dir, "PLAYBOOK.md"), playbookText());
  console.log(dir);
}
