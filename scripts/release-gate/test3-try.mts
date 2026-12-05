// Test 3, arm C (protocol.md, "Test 3"): lets a plain model run the agent on cases it picks, on either
// the accepted release or the proposed change, within a budget of case runs equal to what the gate
// used for that change. Prints each case's answer next to its labelled answer.
// Run: npx tsx scripts/release-gate/test3-try.mts --change <id> --side base|change --cases <key,key,...>
//      npx tsx scripts/release-gate/test3-try.mts --change <id> --budget   (shows what is left)
// Keys look like "fresh3/00004012". Only open golden cases can be run (never sealed, guard or truth).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "../../src/salesforce/index.js";
import { loadShelves } from "../../src/gate/shelves.js";

const { values } = parseArgs({ options: { change: { type: "string" }, side: { type: "string" }, cases: { type: "string" }, budget: { type: "boolean" }, jobs: { type: "string", default: "6" } } });
const id = values.change!;
const OUT = join(REPO_ROOT, "evals", "release-gate", "test3");
const WORK = join(REPO_ROOT, "..", "casepilot-test2");
const budgets = JSON.parse(readFileSync(join(OUT, "budgets.json"), "utf8")) as Record<string, number>;
const usedPath = join(OUT, `armC-${id}-used.json`);
const used = existsSync(usedPath) ? (JSON.parse(readFileSync(usedPath, "utf8")) as { runs: number; log: unknown[] }) : { runs: 0, log: [] };
const left = (budgets[id] ?? 0) - used.runs;
if (values.budget) { console.log(JSON.stringify({ change: id, budget: budgets[id] ?? 0, used: used.runs, left })); process.exit(0); }

const open = new Set(loadShelves(join(REPO_ROOT, "evals", "release-gate", "test2", "shelves.json")).entries.filter((e) => e.shelf === "golden_open").map((e) => e.key));
const keys = values.cases!.split(",").map((k) => k.trim()).filter(Boolean);
const bad = keys.filter((k) => !open.has(k));
if (bad.length) throw new Error(`Not open golden cases: ${bad.join(", ")}.`);
if (keys.length > left) throw new Error(`Only ${left} case runs are left for change ${id}; asked for ${keys.length}.`);
const dir = join(WORK, values.side === "base" ? "copy-base" : `copy-${id}`);
if (!existsSync(dir)) throw new Error(`No copy at ${dir}.`);
const runner = join(dir, "scripts", "release-gate", "test3-try-inner.mts");
copyFileSync(join(REPO_ROOT, "scripts", "release-gate", "test3-try-inner.mts"), runner);
used.runs += keys.length;
used.log.push({ at: new Date().toISOString(), side: values.side, cases: keys });
writeFileSync(usedPath, JSON.stringify(used, null, 1) + "\n");
const r = spawnSync(join(REPO_ROOT, "node_modules", ".bin", "tsx"), [runner, "--keys", keys.join(","), "--jobs", values.jobs!], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
if (r.status !== 0) throw new Error(`The run failed: ${r.stderr.slice(-2000)}`);
process.stdout.write(r.stdout);
console.log(JSON.stringify({ left: left - keys.length }));
