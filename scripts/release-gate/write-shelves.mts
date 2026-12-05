// Rebuilds evals/golden/shelves.json from the labelled sets (src/gate/shelves.ts states the rule). Run after a
// new sealed set is added. Scorecards made on the old shelves stay valid only as the accepted release's
// comparison (see provenScorecard in src/gate/gate.ts).
// Run: npx tsx scripts/release-gate/write-shelves.mts
import { writeFileSync } from "node:fs";
import { buildShelves, SHELVES_PATH } from "../../src/gate/shelves.js";

const shelves = buildShelves();
writeFileSync(SHELVES_PATH, JSON.stringify(shelves, null, 1) + "\n");
console.log(JSON.stringify({ counts: shelves.counts, entries: shelves.entries.length }));
