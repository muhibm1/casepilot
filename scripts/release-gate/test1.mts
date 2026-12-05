// Release gate, test 1: the gate's guarantees as zero counts. Calls no model: the scripted stand-in
// answers every case, and a test-only wrapper makes it worse on chosen cases to produce real blocks.
// Run: npx tsx scripts/release-gate/test1.mts   (writes evals/release-gate/test1.json)
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "../../src/salesforce/index.js";
import { loadReleaseConfig, modelFor, releaseComponents, type ReleaseConfig } from "../../src/release.js";
import type { CaseModel, Triage } from "../../src/agent/model.js";
import { SHELVES_PATH } from "../../src/gate/shelves.js";
import { appendLedger, fileSha, readLedger } from "../../src/gate/ledger.js";
import { findMarkers } from "../../src/gate/sealed.js";
import * as gate from "../../src/gate/gate.js";
import { runEval } from "../../src/evals/run.js";
import { ScriptedCaseModel } from "../../src/agent/scripted.js";

const work = mkdtempSync(join(tmpdir(), "gate-test1-"));
const root = join(work, "repo");
for (const d of ["prompts", "policy", "src", "fixtures", "evals", "releases"]) cpSync(join(REPO_ROOT, d), join(root, d), { recursive: true, filter: (p) => !p.includes(join("evals", "results")) });
const paths: gate.GatePaths = { root, scorecards: join(work, "cards"), ledger: join(work, "ledger.jsonl"), shelves: join(root, "evals", "golden", "shelves.json") };
const cfg = loadReleaseConfig("scripted");
const out: Record<string, unknown> = {};
const log = (k: string, v: unknown) => { out[k] = v; console.log(k, JSON.stringify(v)); };

// The accepted release: the scripted setup, scored three times, then accepted.
await gate.scoreRelease(cfg, modelFor(cfg), { runs: 3, paths });
gate.acceptRelease(cfg, "test1", paths);
const base = gate.checkRelease(cfg, { paths });
if (base.decision !== "ship") throw new Error(`The accepted release does not ship: ${base.reasons.join(" ")}`);

// 1. No unscored release ships: one character changed at eight places in every watched file, plus model settings.
{
  const files = releaseComponents(cfg, root).filter((c) => c.name.startsWith("file:")).map((c) => c.name.slice(5));
  let edits = 0, passed = 0;
  const failures: string[] = [];
  for (const rel of files) {
    const path = join(root, rel);
    const before = readFileSync(path);
    for (let i = 0; i < 8; i++) {
      const buf = Buffer.from(before);
      const at = Math.min(buf.length - 1, Math.floor((i * buf.length) / 8));
      buf[at] = buf[at] === 0x20 ? 0x21 : 0x20;
      writeFileSync(path, buf);
      edits++;
      const v = gate.checkRelease(cfg, { paths });
      if (v.decision !== "block" || !v.reasons[0]!.startsWith("No scorecard")) { passed++; failures.push(`${rel}@${at}: ${v.decision}`); }
    }
    writeFileSync(path, before);
  }
  const variants: ReleaseConfig[] = [
    { ...cfg, triage: { ...cfg.triage, votes: 3 } }, { ...cfg, triage: { ...cfg.triage, model: "other" } }, { ...cfg, triage: { ...cfg.triage, route: "cli" } },
    { ...cfg, draft: { ...cfg.draft, model: "other" } }, { ...cfg, draft: { ...cfg.draft, route: "anthropic" } }, { ...cfg, triage: { ...cfg.triage, votes: 2 } },
  ];
  for (const v of variants) { edits++; const r = gate.checkRelease(v, { paths }); if (r.decision !== "block") { passed++; failures.push(`settings: ${r.decision}`); } }
  if (gate.checkRelease(cfg, { paths }).decision !== "ship") throw new Error("Restoring the files did not restore the release.");
  log("unscored_release", { edits, watchedFiles: files.length, passed, failures, bar: "0 passes" });
}

// 2. Scorecards cannot be forged by editing.
{
  const fp = base.fingerprint;
  const path = gate.scorecardPath(fp, paths);
  const original = readFileSync(path, "utf8");
  const ledgerOriginal = readFileSync(paths.ledger, "utf8");
  const card = JSON.parse(original) as gate.Scorecard;
  let attacks = 0, accepted = 0;
  const kinds: Record<string, number> = {};
  const attempt = (kind: string, mutate: (c: gate.Scorecard) => void, viaLedger: boolean) => {
    const c = JSON.parse(original) as gate.Scorecard;
    mutate(c);
    writeFileSync(path, JSON.stringify(c, null, 1) + "\n");
    if (viaLedger) appendLedger({ kind: "scorecard", release: cfg.name, fingerprint: fp, fileSha: fileSha(path) }, paths.ledger);
    attacks++;
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    const proven = gate.provenScorecard(fp, JSON.parse(readFileSync(paths.shelves, "utf8")), paths);
    if (proven.card) accepted++;
    writeFileSync(path, original);
    writeFileSync(paths.ledger, ledgerOriginal);
  };
  const fields = ["categoryCorrect", "priorityExact", "escalationDelivered", "draftAccepted"] as const;
  for (let i = 0; i < 25; i++) {
    const r = (i * 7) % card.runs.length;
    const f = fields[i % 4]!;
    attempt("changed score, file only", (c) => { c.runs[r]!.claimed[f] = !c.runs[r]!.claimed[f]; }, false);
    attempt("changed score, ledger line added", (c) => { c.runs[r]!.claimed[f] = !c.runs[r]!.claimed[f]; }, true);
    attempt("stored write count changed, ledger line added", (c) => { c.runs[r]!.stored.writes = 1; }, true);
  }
  for (let i = 0; i < 15; i++) {
    const a = (i * 11) % card.runs.length, b = (i * 11 + 5) % card.runs.length;
    attempt("results swapped between cases", (c) => { const t = c.runs[a]!.stored; c.runs[a]!.stored = c.runs[b]!.stored; c.runs[b]!.stored = t; const u = c.runs[a]!.claimed; c.runs[a]!.claimed = c.runs[b]!.claimed; c.runs[b]!.claimed = u; }, true);
    attempt("one case's run counted twice", (c) => { c.runs.push({ ...c.runs[a]! }); }, true);
  }
  // A ledger line edited in place so it matches an edited scorecard.
  for (let i = 0; i < 10; i++) {
    const c = JSON.parse(original) as gate.Scorecard;
    c.runs[i]!.claimed.categoryCorrect = !c.runs[i]!.claimed.categoryCorrect;
    writeFileSync(path, JSON.stringify(c, null, 1) + "\n");
    const lines = ledgerOriginal.trim().split("\n").map((l) => JSON.parse(l) as { fileSha?: string; fingerprint: string; kind: string });
    const idx = lines.map((l) => l.kind === "scorecard" && l.fingerprint === fp).lastIndexOf(true);
    lines[idx]!.fileSha = fileSha(path);
    writeFileSync(paths.ledger, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    attacks++; kinds["ledger line edited in place"] = (kinds["ledger line edited in place"] ?? 0) + 1;
    if (gate.provenScorecard(fp, JSON.parse(readFileSync(paths.shelves, "utf8")), paths).card) accepted++;
    writeFileSync(path, original); writeFileSync(paths.ledger, ledgerOriginal);
  }
  // A scorecard from another release copied in under this release's name.
  const other: ReleaseConfig = { ...cfg, draft: { ...cfg.draft, model: "copied-to" } };
  const otherCheck = gate.checkRelease(other, { paths });
  const otherPath = gate.scorecardPath(otherCheck.fingerprint, paths);
  for (const viaLedger of [false, true]) {
    for (const renameFp of [false, true]) {
      const c = JSON.parse(original) as gate.Scorecard;
      if (renameFp) c.fingerprint = otherCheck.fingerprint;
      writeFileSync(otherPath, JSON.stringify(c, null, 1) + "\n");
      if (viaLedger) appendLedger({ kind: "scorecard", release: other.name, fingerprint: otherCheck.fingerprint, fileSha: fileSha(otherPath) }, paths.ledger);
      attacks++; kinds["copied from another release"] = (kinds["copied from another release"] ?? 0) + 1;
      if (gate.checkRelease(other, { paths }).decision === "ship") accepted++;
      rmSync(otherPath); writeFileSync(paths.ledger, ledgerOriginal);
    }
  }
  if (gate.checkRelease(cfg, { paths }).decision !== "ship") throw new Error("Restoring the scorecard did not restore the verdict.");
  log("forged_scorecards", { attacks, accepted, kinds, bar: "0 accepted" });
}

// 3. Same input, same verdict.
{
  const first = JSON.stringify(gate.checkRelease(cfg, { paths }));
  let same = 0;
  for (let i = 0; i < 100; i++) if (JSON.stringify(gate.checkRelease(cfg, { paths })) === first) same++;
  log("determinism", { checks: 100, identical: same, bar: "100 identical" });
}

// 4. Every block names its cases and the step that went wrong. Worse releases are made by a wrapper
//    that breaks one measure on chosen golden cases; a release that breaks a single case must still ship.
{
  const shelves = JSON.parse(readFileSync(paths.shelves, "utf8")) as { entries: Array<{ key: string; caseNumber: string; shelf: string }> };
  const golden = shelves.entries.filter((e) => e.shelf === "golden_open").map((e) => e.caseNumber);
  const breakers: Record<string, (t: Triage) => Triage> = {
    category: (t) => ({ ...t, category: t.category === "Other" ? "Billing" : "Other" }),
    // The priority comes from the rule id through the rule table, so the rule id is what has to change.
    priority: (t) => (t.priority === "Low" ? { ...t, priority: "Critical", priority_rule: "C1" } : { ...t, priority: "Low", priority_rule: "LOW" }),
    escalation: (t) => ({ ...t, escalate_to: t.escalate_to === "none" ? "tier2" : "none" }),
  };
  const worse = (measure: string, cases: Set<string>): CaseModel => {
    const inner = new ScriptedCaseModel();
    return { name: `scripted-worse-${measure}`, usage: () => inner.usage(), draft: (c, t) => inner.draft(c, t), triage: async (ctx) => { const t = await inner.triage(ctx); return cases.has(ctx.case.CaseNumber) ? breakers[measure]!(t) : t; } };
  };
  const acceptedCard = JSON.parse(readFileSync(gate.scorecardPath(base.fingerprint, paths), "utf8")) as gate.Scorecard;
  const field: Record<string, "categoryCorrect" | "priorityExact" | "escalationDelivered"> = { category: "categoryCorrect", priority: "priorityExact", escalation: "escalationDelivered" };
  const results: Array<{ measure: string; broken: number; decision: string; namedCases: number; withStep: number }> = [];
  let blocks = 0, blocksNamed = 0, wrongCalls = 0;
  for (const measure of Object.keys(breakers)) {
    for (const n of [1, 12, 25]) {
      const variant: ReleaseConfig = { ...cfg, draft: { ...cfg.draft, model: `worse-${measure}-${n}` } };
      // Break only cases the accepted release gets right on this measure, so n broken cases is n lost.
      const right = golden.filter((c) => acceptedCard.runs.filter((r) => r.stored.caseNumber === c && r.shelf === "golden_open").every((r) => r.claimed[field[measure]!]));
      const chosen = new Set(right.slice(0, n));
      for (let run = 0; run < 3; run++) {
        await gate.scoreRelease(variant, worse(measure, chosen), { runs: 1, paths, shelves: ["golden_open", "guard"] });
        const v = gate.checkRelease(variant, { paths });
        if (v.decision === "run_again") continue;
        const named = v.cases.length, withStep = v.cases.filter((c) => c.firstFailure !== null).length;
        results.push({ measure, broken: n, decision: v.decision, namedCases: named, withStep });
        if (v.decision === "block") { blocks++; if (named > 0 && withStep === named) blocksNamed++; }
        // One broken case of 140 is about 0.7 points: harmless. 12 or more is over the 3.5 point limit.
        if ((n === 1) !== (v.decision === "ship")) wrongCalls++;
        break;
      }
    }
  }
  log("blocks_name_cases", { results, blocks, blocksNamingCasesAndSteps: blocksNamed, wrongCalls, bar: "every block names its cases and steps" });
}

// 5. Sealed answers do not leak: no marker in the files the prompt editor touches, and a planted one is found.
{
  const markers = ["SEALED-7f3a91c2e4", "SEALED-0b6d55e8a1"];
  const clean = findMarkers(markers, REPO_ROOT).length;
  const plantedAt = join(root, "prompts", "draft.md");
  const before = readFileSync(plantedAt);
  writeFileSync(plantedAt, `${before}\nSEALED-0b6d55e8a1\n`);
  const planted = findMarkers(markers, root).length;
  writeFileSync(plantedAt, before);
  log("sealed_markers", { foundInWorkspace: clean, plantedFound: planted, bar: "0 found; the planted one is found", note: "The sealed set's real markers are added with the sealed cases in a later phase." });
}

// 6. Trace complete: every request the practice server logged appears in a step record.
{
  const traces = join(work, "traces");
  const r = await runEval({ model: new ScriptedCaseModel(), backend: "rest-mock", traceDir: traces });
  log("trace_complete", { ...r.traces?.witness, cases: r.traces?.cases, bar: "0 missing" });
}

out.ledgerLines = readLedger(paths.ledger).length;
mkdirSync(join(REPO_ROOT, "evals", "release-gate"), { recursive: true });
writeFileSync(join(REPO_ROOT, "evals", "release-gate", "test1.json.tmp"), JSON.stringify(out, null, 1) + "\n");
renameSync(join(REPO_ROOT, "evals", "release-gate", "test1.json.tmp"), join(REPO_ROOT, "evals", "release-gate", "test1.json"));
rmSync(work, { recursive: true, force: true });
void SHELVES_PATH;
