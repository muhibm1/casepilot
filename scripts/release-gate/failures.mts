// Writes a reading file of one scorecard's failed cases on the open golden shelf only (never sealed or
// guard), with each case's text, its labelled answer and what the agent answered, for diagnosis.
// Run: npx tsx scripts/release-gate/failures.mts --card <scorecard.json> --out <file.md>
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { caseSets, expectedFor, loadShelves } from "../../src/gate/shelves.js";
import type { Scorecard } from "../../src/gate/gate.js";

const { values } = parseArgs({ options: { card: { type: "string" }, out: { type: "string" } } });
const card = JSON.parse(readFileSync(values.card!, "utf8")) as Scorecard;
const byKey = new Map(loadShelves().entries.map((e) => [e.key, e]));
const sets = new Map(caseSets().map((s) => [s.set, s]));
const parts: string[] = ["# Failed open golden cases", ""];
let n = 0;
for (const r of card.runs) {
  if (r.shelf !== "golden_open") continue;
  const s = r.claimed;
  const failed = [!s.categoryCorrect && "category", !s.priorityExact && "priority", !s.escalationDelivered && "escalation", !s.draftAccepted && "reply"].filter(Boolean);
  if (failed.length === 0) continue;
  n++;
  const entry = byKey.get(r.key)!;
  const set = sets.get(entry.set)!;
  const kase = (JSON.parse(readFileSync(set.casesPath, "utf8")) as Array<Record<string, unknown>>).find((c) => c.CaseNumber === entry.caseNumber);
  const exp = expectedFor(entry) as unknown as Record<string, unknown>;
  const rec = r.stored.record;
  parts.push(`## ${r.key} (run ${r.run}): failed ${failed.join(", ")}`, "", `Scorer notes: ${s.notes.join("; ") || "none"}`, "",
    "### Case", "", "```json", JSON.stringify(kase, null, 1), "```", "",
    "### Labelled answer", "", "```json", JSON.stringify({ category: exp.category, category_rule: exp.category_rule, priority: exp.priority, priority_rule: exp.priority_rule, escalate: exp.escalate, escalate_to: exp.escalate_to, escalation_rule: exp.escalation_rule, reply_mentions: exp.reply_mentions, reply_avoids: exp.reply_avoids, why: exp._why }, null, 1), "```", "",
    "### What the agent did", "", "```json", JSON.stringify(rec ? { triage: rec.triage, reply: rec.draft.reply, internal_note: rec.draft.internal_note, evidence: rec.draft.evidence, articles_read: rec.contextSummary.articles } : { error: r.stored.error }, null, 1), "```", "");
}
writeFileSync(values.out!, parts.join("\n"));
console.log(`${n} failed cases written to ${values.out}`);
