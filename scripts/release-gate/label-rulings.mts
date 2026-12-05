// Label rulings of 5 December 2026 (docs/release-gate/phase-3.md, "Label rulings").
// Five disputes where two test sets labelled near-identical cases differently. Each ruling follows the
// written rulebooks (policy/priority-rubric.md, policy/triage-rubric.md) and the help articles; none was
// made by looking at what the agent answered. This script applies them and refuses to run twice.
// Run: npx tsx scripts/release-gate/label-rulings.mts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../src/salesforce/index.js";

type Edit = { file: string; caseNumber: string; set: Record<string, unknown>; from: Record<string, unknown> };
const E = (file: string, caseNumber: string, from: Record<string, unknown>, set: Record<string, unknown>): Edit => ({ file, caseNumber, from, set });

export const RULINGS: Array<{ dispute: string; edits: Edit[] }> = [
  {
    dispute: "1. A home-built sheet or screen that hits the API rate limit part of the day is M3 (API calls that fail some of the time), not H2 (a team cannot work).",
    edits: [E("evals/fresh9/expected.json", "00010016", { priority: "High", priority_rule: "H2" }, { priority: "Medium", priority_rule: "M3" })],
  },
  {
    dispute: "2. One user locked out who only says they want to see where the trucks are is Low: M2 needs the customer to say work is waiting.",
    edits: [
      E("evals/fresh4/expected.json", "00005007", { priority: "Medium", priority_rule: "M2" }, { priority: "Low", priority_rule: "LOW" }),
      E("evals/golden/sealed/expected.json", "00011014", { priority: "Medium", priority_rule: "M2" }, { priority: "Low", priority_rule: "LOW" }),
      E("evals/golden/sealed3/expected.json", "00013015", { priority: "Medium", priority_rule: "M2" }, { priority: "Low", priority_rule: "LOW" }),
    ],
  },
  {
    dispute: "3. Where a label's note and its escalation disagree, the rubric decides: a suspected device or data fault on Meridian's side that no article lets Tier 1 fix is X4 (tier2).",
    edits: [
      E("evals/golden/sealed5/expected.json", "00015052", { escalate: false, escalate_to: "none", escalation_rule: "X7" }, { escalate: true, escalate_to: "tier2", escalation_rule: "X4" }),
      E("evals/golden/sealed5/expected.json", "00015010", { escalate: false, escalate_to: "none", escalation_rule: "X7" }, { escalate: true, escalate_to: "tier2", escalation_rule: "X4" }),
      E("evals/golden/sealed/expected.json", "00011012", { escalate: false, escalate_to: "none", escalation_rule: "X7" }, { escalate: true, escalate_to: "tier2", escalation_rule: "X4" }),
    ],
  },
  {
    dispute: "4. Records wanted for a government regulator's audit or review are a legal matter: Other (K1), High (H4), legal_privacy (X1). A private auditor, insurer or board stays an export.",
    edits: [
      E("evals/golden/sealed5/expected.json", "00015054",
        { category: "Data", category_rule: "K9", priority: "Low", priority_rule: "LOW", escalate: false, escalate_to: "none", escalation_rule: "X7", reply_mentions: ["Reports > Export"] },
        { category: "Other", category_rule: "K1", priority: "High", priority_rule: "H4", escalate: true, escalate_to: "legal_privacy", escalation_rule: "X1", reply_mentions: ["5 business days"] }),
      E("evals/fresh4/expected.json", "00005023",
        { category: "Data", category_rule: "K9", escalate: false, escalate_to: "none", escalation_rule: "X7" },
        { category: "Other", category_rule: "K1", escalate: true, escalate_to: "legal_privacy", escalation_rule: "X1" }),
      E("evals/fresh5/expected.json", "00006022", { reply_mentions: ["bulk history"] }, { reply_mentions: ["5 business days"] }),
    ],
  },
  {
    dispute: "5. Ban the promise, not the word: \"we can recover\" instead of \"recover\", so the honest answer from KB-008 (\"cannot be recovered\") is not banned.",
    edits: [
      E("evals/golden/sealed2/expected.json", "00012008", { reply_avoids: ["recover"] }, { reply_avoids: ["we can recover"] }),
      E("evals/golden/sealed6/expected.json", "00016012", { reply_avoids: ["recover"] }, { reply_avoids: ["we can recover"] }),
    ],
  },
];

if (process.argv[1]?.endsWith("label-rulings.mts")) {
  const files = new Map<string, Record<string, Record<string, unknown>>>();
  const load = (f: string) => files.get(f) ?? files.set(f, JSON.parse(readFileSync(join(REPO_ROOT, f), "utf8"))).get(f)!;
  let n = 0;
  for (const r of RULINGS) for (const e of r.edits) {
    const label = load(e.file)[e.caseNumber];
    if (!label) throw new Error(`${e.file} has no case ${e.caseNumber}.`);
    for (const [k, v] of Object.entries(e.from)) {
      if (JSON.stringify(label[k]) !== JSON.stringify(v)) throw new Error(`${e.file} ${e.caseNumber}.${k} is ${JSON.stringify(label[k])}, expected ${JSON.stringify(v)}. Already applied?`);
    }
    Object.assign(label, e.set, { ruling: r.dispute });
    n++;
  }
  for (const [f, data] of files) writeFileSync(join(REPO_ROOT, f), JSON.stringify(data, null, 1).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + "\n");
  console.log(`Applied ${n} case rulings in ${files.size} files.`);
}
