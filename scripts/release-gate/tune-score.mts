// Scores a release on the open golden shelf only, into a scratch folder outside the gate's own
// scorecards and ledger. For checking an instruction change while tuning; never a gate result.
// Run: npx tsx scripts/release-gate/tune-score.mts --release production --out <dir> [--jobs 4]
import { parseArgs } from "node:util";
import { join } from "node:path";
import { loadReleaseConfig, modelFor } from "../../src/release.js";
import { scoreRelease } from "../../src/gate/gate.js";
import { REPO_ROOT } from "../../src/salesforce/index.js";
import { SHELVES_PATH } from "../../src/gate/shelves.js";

const { values } = parseArgs({ options: { release: { type: "string", default: "production" }, out: { type: "string" }, jobs: { type: "string", default: "4" } } });
const cfg = loadReleaseConfig(values.release!);
const out = values.out!;
const { scorecard } = await scoreRelease(cfg, () => modelFor(cfg), { runs: 1, jobs: Number(values.jobs), shelves: ["golden_open"], paths: { root: REPO_ROOT, scorecards: join(out, "scorecards"), ledger: join(out, "ledger.jsonl"), shelves: SHELVES_PATH } });
const rs = scorecard.runs;
const pct = (f: (c: (typeof rs)[number]["claimed"]) => boolean) => Math.round((1000 * rs.filter((r) => f(r.claimed)).length) / rs.length) / 10;
console.log(JSON.stringify({ cases: rs.length, errors: rs.filter((r) => r.stored.error !== undefined).length, category: pct((c) => c.categoryCorrect), priority: pct((c) => c.priorityExact), escalation: pct((c) => c.escalationDelivered), reply: pct((c) => c.draftAccepted) }));
