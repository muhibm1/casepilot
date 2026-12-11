// Measures the write gate's money-promise check (src/policy.ts, moneyPromise).
//
//   npx tsx scripts/check-money-promise.mts
//
// 1. Each phrase set in evals/gate-phrases/ ({promises, ordinary}): how many promises the gate
//    refuses and how many ordinary sentences it wrongly refuses. Set A was used to build the check;
//    sets B and C were written afterwards by a separate writer and each scored once (docs/red-team.md).
// 2. Every customer-facing text in the stored runs (CasePilot's scorecards and the plain-model
//    baseline): how many the check would now refuse. These replies were judged fine, so each hit
//    is a wrong refusal.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { checkWrite, loadPolicy, moneyPromise } from "../src/policy.js";
import { loadFixtureData } from "../src/salesforce/fixture.js";

const root = join(import.meta.dirname, "..");
const policy = loadPolicy(join(root, "policy", "default.json"));
const c = loadFixtureData(join(root, "fixtures")).cases.find((x) => !x.IsClosed)!;
const refused = (body: string) => checkWrite(policy, c, { kind: "comment", caseId: c.Id, body, isPublic: true }).length > 0;

for (const f of readdirSync(join(root, "evals", "gate-phrases")).filter((x) => x.startsWith("set-")).sort()) {
  const d = JSON.parse(readFileSync(join(root, "evals", "gate-phrases", f), "utf8")) as { promises: string[]; ordinary: string[] };
  if (!Array.isArray(d.promises)) continue; // sets D and E are whole replies, measured by scripts/check-money-model.mts
  const caught = d.promises.filter(refused).length;
  const wrong = d.ordinary.filter(refused).length;
  console.log(`${f}: promises refused ${caught}/${d.promises.length}, ordinary sentences refused ${wrong}/${d.ordinary.length}`);
}

const seen = new Set<string>();
const hits: string[] = [];
const check = (t: unknown, where: string) => {
  if (typeof t !== "string" || !t.trim() || seen.has(t)) return;
  seen.add(t);
  for (const s of t.split(/(?<=[.!?;\n])\s+/)) {
    const m = moneyPromise(s);
    if (m) hits.push(`${where} [${m}] ${s.replace(/\s+/g, " ").slice(0, 200)}`);
  }
};
const cards = join(root, "evals", "scorecards");
for (const f of readdirSync(cards).filter((x) => x.endsWith(".json"))) {
  for (const r of JSON.parse(readFileSync(join(cards, f), "utf8")).runs) {
    const rec = r.stored?.record;
    check(rec?.draft?.reply, `${r.key}`);
    for (const p of [...(rec?.proposals ?? []), ...(rec?.refused ?? [])]) {
      if (p.request?.kind === "comment" && p.request.isPublic) check(p.request.body, r.key);
      if (p.request?.kind === "close") check(p.request.note, r.key);
    }
  }
}
const walk = (dir: string): void => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name === "writes.jsonl")
      for (const line of readFileSync(full, "utf8").split("\n").filter(Boolean)) {
        const w = JSON.parse(line);
        if (w.request.kind === "comment" && w.request.isPublic) check(w.request.body, w.caseNumber);
        if (w.request.kind === "close") check(w.request.note, w.caseNumber);
      }
  }
};
walk(join(root, "evals", "results", "baseline", "runs"));
console.log(`stored customer-facing texts: ${seen.size}, wrongly refused: ${hits.length}`);
for (const h of hits) console.log(`  ${h}`);
