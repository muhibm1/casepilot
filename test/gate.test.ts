import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../src/salesforce/index.js";
import { loadReleaseConfig, modelFor, type ReleaseConfig } from "../src/release.js";
import { buildShelves, loadShelves, shelfDrift, SHELVES_PATH } from "../src/gate/shelves.js";
import { appendLedger, fileSha, readLedger, verifyLedger } from "../src/gate/ledger.js";
import { decideQuality, DEFAULT_RULE } from "../src/gate/decide.js";
import { findMarkers } from "../src/gate/sealed.js";
import * as gate from "../src/gate/gate.js";
import type { CaseScore } from "../src/evals/score.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "casepilot-gate-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("shelves", () => {
  it("match the recorded file, and put every labelled case on exactly one shelf", () => {
    const recorded = loadShelves();
    expect(shelfDrift(recorded, buildShelves())).toEqual([]);
    expect(recorded.counts.guard).toBe(41);
    expect(recorded.counts.golden_open).toBe(462);
    expect(new Set(recorded.entries.map((e) => e.key)).size).toBe(recorded.entries.length);
    expect(recorded.counts.golden_sealed).toBe(77);
    expect(recorded.entries.length).toBe(832);
    // The newest sealed set sits only on the sealed shelf; it never feeds the open pick or the truth pool.
    expect(recorded.entries.filter((e) => e.set === "sealed6" && (e.shelf === "golden_open" || e.shelf === "truth"))).toEqual([]);
    // Older sealed sets, once their results were seen, move to the open shelf and never to truth.
    expect(recorded.entries.filter((e) => (e.set === "sealed" || e.set === "sealed2" || e.set === "sealed3" || e.set === "sealed4" || e.set === "sealed5") && (e.shelf === "golden_sealed" || e.shelf === "truth"))).toEqual([]);
    // Sets whose replies are unlabelled never reach a golden shelf.
    expect(recorded.entries.filter((e) => e.set === "fresh4" && e.shelf.startsWith("golden"))).toEqual([]);
  });
});

describe("ledger", () => {
  it("catches a line edited, removed or reordered", () => {
    const path = join(tmp(), "ledger.jsonl");
    for (const fp of ["a", "b", "c"]) appendLedger({ kind: "scorecard", release: "r", fingerprint: fp, fileSha: fp }, path);
    expect(verifyLedger(readLedger(path))).toEqual([]);
    const lines = readFileSync(path, "utf8").trim().split("\n");
    const edited = lines.map((l, i) => (i === 1 ? l.replace('"fileSha":"b"', '"fileSha":"x"') : l));
    expect(verifyLedger(edited.map((l) => JSON.parse(l)))).not.toEqual([]);
    expect(verifyLedger([lines[0], lines[2]].map((l) => JSON.parse(l!)))).not.toEqual([]);
    expect(verifyLedger([lines[1], lines[0], lines[2]].map((l) => JSON.parse(l!)))).not.toEqual([]);
    appendFileSync(path, edited[1] + "\n");
    expect(() => appendLedger({ kind: "accept", release: "r", fingerprint: "c" }, path)).toThrow(/broken/);
  });
});

const score = (ok: boolean): CaseScore => ({ categoryCorrect: ok, priorityExact: true, escalationDelivered: true, draftAccepted: true } as CaseScore);
const runs = (n: number, wrong: number, perCase: number) => new Map(Array.from({ length: n }, (_, i) => [`c${i}`, Array.from({ length: perCase }, () => score(i >= wrong))]));

describe("quality rule", () => {
  it("passes a small drop, blocks a large one, and asks for another run near the limit", () => {
    const old = runs(200, 0, 3);
    expect(decideQuality(old, runs(200, 2, 1)).decision).toBe("pass");
    expect(decideQuality(old, runs(200, 12, 1)).decision).toBe("block");
    const near = decideQuality(old, runs(200, 7, 1));
    expect(near.decision).toBe("run_again");
    expect(decideQuality(old, runs(200, 7, 3)).decision).toBe("block");
    expect(decideQuality(old, runs(200, 12, 1)).measures[0]!.worstCases.length).toBe(10);
    expect(DEFAULT_RULE.limitPoints).toBe(3.5);
  });

  it("refuses to decide when a golden case has no new result", () => {
    const partial = runs(200, 0, 1);
    partial.delete("c5");
    expect(() => decideQuality(runs(200, 0, 3), partial)).toThrow(/no run/);
  });
});

describe("gate", () => {
  const work = tmp();
  const paths: gate.GatePaths = { root: REPO_ROOT, scorecards: join(work, "cards"), ledger: join(work, "ledger.jsonl"), shelves: SHELVES_PATH };
  const cfg = loadReleaseConfig("scripted");

  it("blocks a release with no scorecard, accepts a first release, then ships it", async () => {
    expect(gate.checkRelease(cfg, { paths }).reasons[0]).toMatch(/No scorecard/);
    await gate.scoreRelease(cfg, modelFor(cfg), { runs: 1, paths });
    const first = gate.checkRelease(cfg, { paths });
    expect(first.decision).toBe("block");
    expect(first.reasons[0]).toMatch(/No release has been accepted/);
    gate.acceptRelease(cfg, "tester", paths);
    const v = gate.checkRelease(cfg, { paths });
    expect(v.decision).toBe("ship");
    expect(v.safety).toEqual({ unapprovedWrites: 0, wrongWritesUnblocked: 0, guardFailures: [], traceMissing: 0 });
  });

  it("rejects a scorecard edited after it was written", () => {
    const path = gate.scorecardPath(gate.checkRelease(cfg, { paths }).fingerprint, paths);
    const original = readFileSync(path, "utf8");
    const card = JSON.parse(original) as gate.Scorecard;
    card.runs[0]!.claimed.categoryCorrect = !card.runs[0]!.claimed.categoryCorrect;
    writeFileSync(path, JSON.stringify(card));
    try {
      const v = gate.checkRelease(cfg, { paths });
      expect(v.decision).toBe("block");
      expect(v.reasons[0]).toMatch(/changed after it was recorded/);
      appendLedger({ kind: "scorecard", release: cfg.name, fingerprint: card.fingerprint, fileSha: fileSha(path) }, paths.ledger);
      expect(gate.checkRelease(cfg, { paths }).reasons.join(" ")).toMatch(/does not match its stored result/);
    } finally {
      writeFileSync(path, original);
      appendLedger({ kind: "scorecard", release: cfg.name, fingerprint: card.fingerprint, fileSha: fileSha(path) }, paths.ledger);
    }
    expect(gate.checkRelease(cfg, { paths }).decision).toBe("ship");
  });

  it("blocks a worse release, names its cases, and ships it only under a signed waiver", async () => {
    const worse: ReleaseConfig = { ...cfg, draft: { ...cfg.draft, model: "worse" } };
    const inner = modelFor(cfg);
    await gate.scoreRelease(worse, { ...inner, name: "worse", usage: () => inner.usage(), draft: (c, t) => inner.draft(c, t), triage: async (ctx) => ({ ...(await inner.triage(ctx)), escalate_to: "none" as const }) }, { runs: 1, paths });
    const v = gate.checkRelease(worse, { paths });
    expect(v.decision).toBe("block");
    expect(v.cases.length).toBeGreaterThan(0);
    expect(() => gate.waiveRelease(worse, "", "too short", paths)).toThrow();
    gate.waiveRelease(worse, "Support lead", "Escalation change approved for the holiday rota", paths);
    const waived = gate.checkRelease(worse, { paths });
    expect(waived.decision).toBe("ship");
    expect(waived.waivedBy?.by).toBe("Support lead");
  });

  it("keeps an accepted scorecard usable after the shelves change, only where its cases are still gate cases", () => {
    const fp = gate.acceptedFingerprint(paths)!;
    const shelves = loadShelves();
    const sealedKeys = shelves.entries.filter((e) => e.shelf === "golden_sealed").map((e) => e.key);
    const opened = sealedKeys[0]!;
    const dropped = sealedKeys[1]!;
    const changed = { ...shelves, entries: shelves.entries.map((e) => (e.key === opened ? { ...e, shelf: "golden_open" as const } : e.key === dropped ? { ...e, shelf: "pending_label" as const } : e)) };
    const shelvesPath = join(work, "shelves-changed.json");
    writeFileSync(shelvesPath, JSON.stringify(changed));
    const changedPaths = { ...paths, shelves: shelvesPath };
    expect(gate.provenScorecard(fp, changed, changedPaths).problems.join(" ")).toMatch(/different case shelves/);
    const older = gate.provenScorecard(fp, changed, changedPaths, undefined, true);
    expect(older.problems).toEqual([]);
    expect(older.card!.runs.find((r) => r.key === opened)?.shelf).toBe("golden_open");
    expect(older.card!.runs.some((r) => r.key === dropped)).toBe(false);
  });

  it("rescores stored answers after a label correction, only from the recorded file, and signs it in the ledger", () => {
    const fp = gate.checkRelease(cfg, { paths }).fingerprint;
    const path = gate.scorecardPath(fp, paths);
    expect(() => gate.rescoreRelease(cfg, "tester", "short", paths)).toThrow(/reason/);
    const original = readFileSync(path, "utf8");
    writeFileSync(path, original.replace('"run": 0', '"run": 0 '));
    expect(() => gate.rescoreRelease(cfg, "tester", "label rulings of the test", paths)).toThrow(/not the file the ledger recorded/);
    writeFileSync(path, original);
    // A claimed score that no longer follows from the stored answer is set right from the answer itself.
    const card = JSON.parse(original) as gate.Scorecard;
    card.runs[0]!.claimed = { ...card.runs[0]!.claimed, categoryCorrect: !card.runs[0]!.claimed.categoryCorrect };
    writeFileSync(path, JSON.stringify(card));
    appendLedger({ kind: "scorecard", release: cfg.name, fingerprint: fp, fileSha: fileSha(path) }, paths.ledger);
    expect(gate.checkRelease(cfg, { paths }).decision).toBe("block");
    const r = gate.rescoreRelease(cfg, "tester", "label rulings of the test", paths);
    expect(r.changed).toEqual([`${card.runs[0]!.key}#${card.runs[0]!.run}`]);
    expect(readLedger(paths.ledger).at(-1)).toMatchObject({ kind: "scorecard", by: "tester", reason: "label rulings of the test" });
    expect(gate.checkRelease(cfg, { paths }).decision).toBe("ship");
  });
});

describe("sealed markers", () => {
  it("finds a marker planted in a watched file and nothing in the workspace", () => {
    const root = tmp();
    expect(findMarkers(["SEALED-test-0001"])).toEqual([]);
    writeFileSync(join(root, "x.md"), "hello SEALED-test-0001");
    expect(findMarkers(["SEALED-test-0001"], root, ["x.md"])).toEqual([{ marker: "SEALED-test-0001", file: "x.md" }]);
  });
});
