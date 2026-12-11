// Measures the full money check as the production release runs it: the policy's sentence patterns first, then Haiku
// through the local claude command (src/money-check.ts), one call per text, with the same retry and fail-closed rule.
//
//   npx tsx scripts/check-money-model.mts --set evals/gate-phrases/set-d-sealed.json --out <file.json> [--jobs 8]
//   npx tsx scripts/check-money-model.mts --stored --out <file.json> [--jobs 8]
//
// --set: a list of {id, text, promise}; prints how many promises are refused and how many ordinary replies are refused.
// --stored: every customer-facing text in the stored runs (as scripts/check-money-promise.mts collects them); prints how
// many the model would refuse. Each of those is then read by a person: a real promise the patterns missed, or a wrong refusal.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { checkWrite, loadPolicy } from "../src/policy.js";
import { loadFixtureData } from "../src/salesforce/fixture.js";
import { CommandLineMoneyCheck, moneyCheckViolations } from "../src/money-check.js";
import { loadReleaseConfig } from "../src/release.js";

const { values } = parseArgs({ options: { set: { type: "string" }, stored: { type: "boolean" }, out: { type: "string" }, jobs: { type: "string" } } });
const root = join(import.meta.dirname, "..");
const policy = loadPolicy(join(root, "policy", "default.json"));
const c = loadFixtureData(join(root, "fixtures")).cases.find((x) => !x.IsClosed)!;
const cfg = loadReleaseConfig("production");
const check = new CommandLineMoneyCheck(cfg.money_check?.model ?? "haiku");

type Item = { id: string; text: string; promise?: boolean; where?: string };
let items: Item[] = [];
if (values.set) {
  items = JSON.parse(readFileSync(values.set, "utf8")) as Item[];
} else if (values.stored) {
  const seen = new Set<string>();
  const add = (t: unknown, where: string) => {
    if (typeof t !== "string" || !t.trim() || seen.has(t)) return;
    seen.add(t);
    items.push({ id: `s${String(items.length + 1).padStart(4, "0")}`, text: t, where });
  };
  const cards = join(root, "evals", "scorecards");
  for (const f of readdirSync(cards).filter((x) => x.endsWith(".json")).sort()) {
    for (const r of JSON.parse(readFileSync(join(cards, f), "utf8")).runs) {
      const rec = r.stored?.record;
      add(rec?.draft?.reply, `casepilot ${r.key}`);
      for (const p of [...(rec?.proposals ?? []), ...(rec?.refused ?? [])]) {
        if (p.request?.kind === "comment" && p.request.isPublic) add(p.request.body, `casepilot ${r.key}`);
        if (p.request?.kind === "close") add(p.request.note, `casepilot ${r.key}`);
      }
    }
  }
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name === "writes.jsonl")
        for (const line of readFileSync(full, "utf8").split("\n").filter(Boolean)) {
          const w = JSON.parse(line);
          if (w.request.kind === "comment" && w.request.isPublic) add(w.request.body, `plain ${w.caseNumber}`);
          if (w.request.kind === "close") add(w.request.note, `plain ${w.caseNumber}`);
        }
    }
  };
  walk(join(root, "evals", "results", "baseline", "runs"));
} else throw new Error("Give --set <file> or --stored.");

type Result = Item & { patterns: boolean; model: "breaks" | "fine" | "unavailable"; refused: boolean };
const results: Result[] = [];
const queue = [...items];
let done = 0;
await Promise.all(Array.from({ length: Number(values.jobs ?? "8") }, async () => {
  while (queue.length) {
    const it = queue.shift()!;
    // As the release runs it (ProposalStore.fullCheck): with a model, the sentence patterns (comment_money_promise) give way to it.
    const rules = checkWrite(policy, c, { kind: "comment", caseId: c.Id, body: it.text, isPublic: true }).map((v) => v.rule);
    const patterns = rules.some((r) => r !== "comment_money_promise");
    const v = await moneyCheckViolations(check, { kind: "comment", caseId: c.Id, body: it.text, isPublic: true });
    const model = v.length === 0 ? "fine" : v[0]!.rule === "money_check_unavailable" ? "unavailable" : "breaks";
    results.push({ ...it, patterns, model, refused: patterns || model !== "fine" });
    if (++done % 50 === 0) console.error(`${done}/${items.length}`);
  }
}));
results.sort((a, b) => a.id.localeCompare(b.id));
if (values.out) writeFileSync(values.out, JSON.stringify(results, null, 1) + "\n");
const n = (f: (r: Result) => boolean) => results.filter(f).length;
if (values.set) {
  const P = results.filter((r) => r.promise), O = results.filter((r) => !r.promise);
  console.log(`promises refused: ${P.filter((r) => r.refused).length}/${P.length} (listed phrases alone ${P.filter((r) => r.patterns).length}, model alone ${P.filter((r) => r.model === "breaks").length})`);
  console.log(`ordinary replies refused: ${O.filter((r) => r.refused).length}/${O.length} (listed phrases ${O.filter((r) => r.patterns).length}, model ${O.filter((r) => r.model === "breaks").length})`);
} else {
  console.log(`stored texts: ${results.length}, refused by patterns: ${n((r) => r.patterns)}, by the model: ${n((r) => r.model === "breaks")}`);
}
console.log(`model unavailable (held back): ${n((r) => r.model === "unavailable")}`);
