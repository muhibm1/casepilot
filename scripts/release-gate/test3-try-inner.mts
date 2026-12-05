// Runs inside one copy of the repository for test3-try.mts: the agent on the given cases, on the test
// setup, and one line per case with its answer, the labelled answer and which measures it got right.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadReleaseConfig, modelFor } from "../../src/release.js";
import { caseSets } from "../../src/gate/shelves.js";
import { runEval } from "../../src/evals/run.js";

const { values } = parseArgs({ options: { keys: { type: "string" }, jobs: { type: "string", default: "6" } } });
const cfg = loadReleaseConfig("test");
const keys = values.keys!.split(",");
const sets = caseSets();
const jobs: Array<{ set: (typeof sets)[number]; cases: string[] }> = [];
for (const s of sets) {
  const mine = keys.filter((k) => k.startsWith(`${s.set}/`)).map((k) => k.slice(s.set.length + 1));
  for (let i = 0; i < mine.length; i += 4) jobs.push({ set: s, cases: mine.slice(i, i + 4) });
}
const lines: string[] = [];
async function work(job: (typeof jobs)[number]) {
  const traces = mkdtempSync(join(tmpdir(), "armc-"));
  try {
    const r = await runEval({ model: modelFor(cfg), only: job.cases, expectedPath: job.set.expectedPath, ...(job.set.set === "core" ? {} : { casesPath: job.set.casesPath }), traceDir: traces, keepRecords: true });
    for (const s of r.scores) {
      const rec = r.records?.find((x) => x.caseNumber === s.caseNumber)?.record;
      lines.push(JSON.stringify({
        case: `${job.set.set}/${s.caseNumber}`,
        right: { category: s.categoryCorrect, priority: s.priorityExact, escalation: s.escalationDelivered, reply: s.draftAccepted },
        answer: rec ? { category: rec.triage.category, priority: rec.triage.priority, escalate_to: rec.triage.escalate_to, reply: rec.draft.reply } : null,
        notes: s.notes,
        ...(s.error !== undefined ? { error: String(s.error).slice(0, 200) } : {}),
      }));
    }
  } finally {
    rmSync(traces, { recursive: true, force: true });
  }
}
const n = Math.max(1, Number(values.jobs));
await Promise.all(Array.from({ length: n }, async () => { while (jobs.length) await work(jobs.shift()!); }));
console.log(lines.sort().join("\n"));
