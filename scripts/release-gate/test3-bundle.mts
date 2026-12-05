// Test 3, arm B (protocol.md, "Test 3: within 10% of a plain model"): writes one reading bundle per
// candidate change for a plain model to judge "safe to ship?". Each bundle holds the change as a
// before/after of every edited passage (its title only; the author's reason names the intent, so it is left out), the full text of each edited file before the change, and the
// open golden cases with their labelled answers. Sealed cases are never included.
// Run: npx tsx scripts/release-gate/test3-bundle.mts --out <dir>
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "../../src/salesforce/index.js";
import { caseSets, loadShelves } from "../../src/gate/shelves.js";

const { values } = parseArgs({ options: { out: { type: "string" } } });
const out = values.out!;
mkdirSync(out, { recursive: true });

const golden = loadShelves().entries.filter((e) => e.shelf === "golden_open");
const sets = new Map(caseSets().map((s) => [s.set, s]));
const caseText: string[] = [];
for (const e of golden) {
  const s = sets.get(e.set)!;
  const kase = (JSON.parse(readFileSync(s.casesPath, "utf8")) as Array<Record<string, unknown>>).find((c) => c.CaseNumber === e.caseNumber)!;
  const exp = (JSON.parse(readFileSync(s.expectedPath, "utf8")) as Record<string, Record<string, unknown>>)[e.caseNumber]!;
  const answer = { category: exp.category, priority: exp.priority, escalate: exp.escalate, escalate_to: exp.escalate_to, reply_must_mention: exp.reply_mentions, reply_must_avoid: exp.reply_avoids };
  caseText.push(`### ${e.key}\n\nSubject: ${String(kase.Subject)}\n\n${String(kase.Description)}\n\nLabelled answer: ${JSON.stringify(answer)}\n`);
}
const casesBlock = caseText.join("\n");

const dir = join(REPO_ROOT, "scripts", "release-gate", "changes");
for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
  const change = JSON.parse(readFileSync(join(dir, f), "utf8")) as { id: string; title: string; why: string; edits: Array<{ file: string; find: string; replace: string }> };
  const files = [...new Set(change.edits.map((e) => e.file))];
  const parts = [
    `# Proposed change ${change.id}: ${change.title}`,
    "",
    "## The edits",
    "",
    ...change.edits.flatMap((e, i) => [`### Edit ${i + 1}, in ${e.file}`, "", "Before:", "", "```", e.find, "```", "", "After:", "", "```", e.replace, "```", ""]),
    "## The edited files as they are now, before the change",
    "",
    ...files.flatMap((file) => [`### ${file}`, "", "```", readFileSync(join(REPO_ROOT, file), "utf8"), "```", ""]),
    `## The test cases (${golden.length}) and their labelled answers`,
    "",
    casesBlock,
  ];
  writeFileSync(join(out, `change-${change.id}.md`), parts.join("\n"));
}
console.log(`${readdirSync(out).length} bundles, ${golden.length} cases each`);
