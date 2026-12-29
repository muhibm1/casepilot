// Fails when the repository text drifts from its own rules: no harness or vendor attribution,
// and no cost or credit figures in public write-ups (they belong in private notes).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, extname } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const SKIP = new Set(["node_modules", ".git", "dist", "data", ".pipeline"]);
const EXT = new Set([".ts", ".md", ".json", ".mjs", ".yml", ".yaml"]);
const RULES = [
  { re: /co-authored-by|generated with|the harness|claude\.ai\/code/i, why: "attribution text" },
  { re: /\$\s?\d+(\.\d+)?\s*(of )?(api )?(credit|spend)/i, why: "cost figure in public text" },
];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (EXT.has(extname(name))) yield p;
  }
}

let bad = 0;
for (const file of walk(ROOT)) {
  if (file.endsWith("scripts/check-text.mjs")) continue;
  // Scorecards hold the agent's recorded output, hash-locked in the gate ledger; they are records, not write-ups.
  if (file.includes("/evals/scorecards/") || file.includes("/scorecards/")) continue;
  // Case fixtures, labels and recorded runs under evals/ are data, not write-ups. Their text is a
  // fleet-tracking customer's, where "the harness" is a vehicle's wiring harness.
  if (file.includes("/evals/") && file.endsWith(".json")) continue;
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    for (const r of RULES) if (r.re.test(line)) { console.error(`${file.replace(ROOT, "")}:${i + 1}: ${r.why}`); bad++; }
  });
}
if (bad) { console.error(`${bad} line(s) break the text rules.`); process.exit(1); }
console.log("Text rules: clean.");
