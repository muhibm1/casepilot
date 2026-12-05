// Test 2 helper (protocol.md, "Test 2"): runs inside one copy of the repository (the accepted release or
// one candidate change applied to it), so the agent reads that copy's prompts and rulebooks. Scorecards,
// ledgers and shelves live in the main repository, passed with --main.
//   --do truth --runs 1      score the truth pool
//   --do gate --runs 1       score the gate's shelves (golden open, golden sealed, guard)
//   --do check               print the gate's verdict as JSON (no model call)
//   --do accept              record this release as the accepted one in the test 2 gate ledger
//   --reuse <fingerprint>    reuse stored triage answers from that release's scorecard when the triage step is unchanged
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "../../src/salesforce/index.js";
import { fingerprint, loadReleaseConfig, modelFor } from "../../src/release.js";
import * as gate from "../../src/gate/gate.js";

const { values } = parseArgs({ options: { do: { type: "string" }, main: { type: "string" }, runs: { type: "string", default: "1" }, jobs: { type: "string", default: "6" }, reuse: { type: "string" }, shelves: { type: "string" }, traces: { type: "string" }, release: { type: "string", default: "test" } } });
const main = values.main!;
const cfg = loadReleaseConfig(values.release!);
const kind = values.do === "truth" ? "truth" : "gate";
const dir = join(main, "evals", "release-gate", "test2", kind);
const paths: gate.GatePaths = { root: REPO_ROOT, scorecards: join(dir, "scorecards"), ledger: join(dir, "ledger.jsonl"), shelves: values.shelves ?? join(main, "evals", "golden", "shelves.json") };
const fp = fingerprint(cfg, REPO_ROOT).release;

if (values.do === "truth" || values.do === "gate") {
  const reusePath = values.reuse ? gate.scorecardPath(values.reuse, paths) : undefined;
  const reuseTriageFrom = reusePath && existsSync(reusePath) ? (JSON.parse(readFileSync(reusePath, "utf8")) as gate.Scorecard) : undefined;
  await gate.scoreRelease(cfg, () => modelFor(cfg), {
    runs: Number(values.runs),
    paths,
    shelves: kind === "truth" ? ["truth"] : gate.GATE_SHELVES,
    jobs: Number(values.jobs),
    ...(values.traces ? { keepTraces: values.traces } : {}),
    ...(reuseTriageFrom ? { reuseTriageFrom } : {}),
  });
  console.log(JSON.stringify({ done: values.do, fingerprint: fp }));
} else if (values.do === "check") {
  console.log(JSON.stringify(gate.checkRelease(cfg, { paths })));
} else if (values.do === "accept") {
  gate.acceptRelease(cfg, "test 2 (the release every candidate is compared with)", paths);
  console.log(JSON.stringify({ accepted: fp }));
} else if (values.do === "fingerprint") {
  console.log(JSON.stringify(fingerprint(cfg, REPO_ROOT)));
} else {
  throw new Error("--do takes truth, gate, check, accept or fingerprint.");
}
