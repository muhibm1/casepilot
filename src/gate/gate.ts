import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "../salesforce/index.js";
import type { CaseModel } from "../agent/model.js";
import { runEval, type StoredRun } from "../evals/run.js";
import { scoreRun, type CaseScore } from "../evals/score.js";
import { fingerprint, moneyCheckOf, type ReleaseConfig, type Component } from "../release.js";
import { buildShelves, caseSets, expectedFor, loadShelves, SEALED_SETS, shelfDrift, SHELVES_PATH, type ShelfEntry, type ShelfName, type Shelves } from "./shelves.js";
import { appendLedger, fileSha, LEDGER_PATH, readLedger, verifyLedger } from "./ledger.js";
import { decideQuality, DEFAULT_RULE, guardPasses, type QualityDecision, type QualityRule } from "./decide.js";
import { findMarkers } from "./sealed.js";

/** The marker string of every case in every sealed set, from the sets' labels. */
export function sealedMarkers(root = REPO_ROOT): string[] {
  return SEALED_SETS.flatMap((name) => {
    const path = join(root, "evals", "golden", name, "expected.json");
    if (!existsSync(path)) return [];
    const all = JSON.parse(readFileSync(path, "utf8")) as Record<string, { _marker?: string }>;
    return Object.values(all).map((e) => e?._marker).filter((m): m is string => typeof m === "string");
  });
}

/**
 * The CasePilot release gate.
 *
 * `scoreRelease` runs a release on the gate's shelves (this is the only part that calls a model) and
 * writes a scorecard: every case's stored result, plus the scores claimed from them.
 *
 * `checkRelease` calls no model. It recomputes the fingerprint of the files in front of it, finds the
 * scorecard with that fingerprint, proves the scorecard was not edited (ledger), scores every stored
 * result again itself, and compares the release with the accepted one. No scorecard, no ship.
 */

export const SCORECARD_DIR = join(REPO_ROOT, "evals", "scorecards");
export const GATE_SHELVES: ShelfName[] = ["golden_open", "golden_sealed", "guard"];

export interface ScorecardRun {
  key: string;
  shelf: ShelfName;
  run: number;
  stored: StoredRun;
  /** The score claimed for this run when it was written; the gate recomputes it and compares. */
  claimed: CaseScore;
}

export interface Scorecard {
  version: 1;
  release: string;
  fingerprint: string;
  steps: { triage: string; draft: string };
  components: Component[];
  shelvesSha: string;
  model: string;
  runs: ScorecardRun[];
}

export interface GatePaths {
  root: string;
  scorecards: string;
  ledger: string;
  shelves: string;
}

export const DEFAULT_PATHS: GatePaths = { root: REPO_ROOT, scorecards: SCORECARD_DIR, ledger: LEDGER_PATH, shelves: SHELVES_PATH };

/** The floor every measure must reach on the production scorecard (protocol step 5; raised from 92% to 95% by the owner on 4 December 2026). */
export const PRODUCTION_FLOOR_PCT = 95;

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export const scorecardPath = (fp: string, paths = DEFAULT_PATHS) => join(paths.scorecards, `${fp}.json`);

/** Without durations, which change from run to run and are not part of any measure. */
const comparable = (c: CaseScore) => JSON.stringify({ ...c, durationMs: 0 });

/**
 * Brings every chosen case up to `runs` results in the release's scorecard, running only what is
 * missing, so an interrupted scoring resumes where it stopped. Parts run `jobs` at a time; the
 * scorecard is saved after each part and recorded in the ledger at the end.
 */
/**
 * A model that answers triage from another scorecard's stored run of the same case and run number, and
 * calls the real model only for the steps after it. Used only when both releases have the same triage
 * step fingerprint, so the stored answer is exactly what this release's triage step could have given.
 */
export function reuseTriage(inner: CaseModel, stored: Map<string, StoredRun["record"]>, set: string, run: number): CaseModel {
  return {
    name: inner.name,
    triage: async (ctx) => stored.get(`${set}/${ctx.case.CaseNumber}#${run}`)?.triage ?? inner.triage(ctx),
    draft: (ctx, t) => inner.draft(ctx, t),
    ...(inner.revise ? { revise: (ctx: Parameters<NonNullable<CaseModel["revise"]>>[0], t: Parameters<NonNullable<CaseModel["revise"]>>[1], d: Parameters<NonNullable<CaseModel["revise"]>>[2]) => inner.revise!(ctx, t, d) } : {}),
    usage: () => inner.usage(),
  };
}

export async function scoreRelease(cfg: ReleaseConfig, model: CaseModel | (() => CaseModel), opts: { runs: number; paths?: GatePaths; shelves?: ShelfName[]; only?: string[]; keepTraces?: string; jobs?: number; reuseTriageFrom?: Scorecard }): Promise<{ path: string; scorecard: Scorecard }> {
  const paths = opts.paths ?? DEFAULT_PATHS;
  const fp = fingerprint(cfg, paths.root);
  // Protocol, test 2: a change that leaves the triage step's files alone reuses the stored triage answers.
  const reuse = opts.reuseTriageFrom && opts.reuseTriageFrom.steps.triage === fp.steps.triage ? opts.reuseTriageFrom : undefined;
  const storedTriage = new Map((reuse?.runs ?? []).filter((r) => r.stored.record && r.stored.error === undefined).map((r) => [`${r.key}#${r.run}`, r.stored.record]));
  const makeModel = typeof model === "function" ? model : () => model;
  const moneyCheck = moneyCheckOf(cfg);
  const partModel = (set: string, run: number) => (reuse ? reuseTriage(makeModel(), storedTriage, set, run) : makeModel());
  const shelves = loadShelves(paths.shelves);
  const drift = shelfDrift(shelves, buildShelves(paths.root));
  if (drift.length > 0) throw new Error(`The case labels changed since the shelves were recorded (${drift.length}, first ${drift[0]}). Rebuild the shelves first.`);
  const path = scorecardPath(fp.release, paths);
  const card: Scorecard = existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as Scorecard)
    : { version: 1, release: cfg.name, fingerprint: fp.release, steps: fp.steps, components: fp.components, shelvesSha: sha(readFileSync(paths.shelves)), model: makeModel().name, runs: [] };
  const want = new Set(opts.shelves ?? GATE_SHELVES);
  const entries = shelves.entries.filter((e) => want.has(e.shelf) && (!opts.only || opts.only.includes(e.key)));
  const have = (k: string) => card.runs.filter((x) => x.key === k).length;
  type Part = { run: number; set: ReturnType<typeof caseSets>[number]; cases: ShelfEntry[]; last: boolean };
  // Parts of at most 8 cases from one set that still lack this run.
  const partsFor = (run: number, last: boolean): Part[] => {
    const out: Part[] = [];
    for (const set of caseSets(paths.root)) {
      const cases = entries.filter((e) => e.set === set.set && have(e.key) <= run);
      for (let i = 0; i < cases.length; i += 8) out.push({ run, set, cases: cases.slice(i, i + 8), last });
    }
    return out;
  };
  mkdirSync(paths.scorecards, { recursive: true });
  const save = () => writeFileSync(path, JSON.stringify(card, null, 1) + "\n");
  const work = async (part: Part) => {
    const traceDir = opts.keepTraces ? join(opts.keepTraces, fp.release.slice(0, 16), `run${part.run}`, part.set.set) : mkdtempSync(join(tmpdir(), "casepilot-gate-"));
    try {
      const result = await runEval({
        model: partModel(part.set.set, part.run),
        only: part.cases.map((e) => e.caseNumber),
        expectedPath: part.set.expectedPath,
        ...(part.set.set === "core" ? {} : { casesPath: part.set.casesPath }),
        release: { name: cfg.name, fingerprint: fp.release, steps: fp.steps },
        traceDir,
        keepRecords: true,
        ...(moneyCheck ? { moneyCheck } : {}),
      });
      for (const stored of result.records ?? []) {
        const entry = part.cases.find((e) => e.caseNumber === stored.caseNumber)!;
        if (have(entry.key) > part.run) continue;
        // A run that failed to finish (a timeout, a broken answer) is tried again up to twice before it counts.
        if (stored.error !== undefined && !part.last) continue;
        const claimed = result.scores.find((s) => s.caseNumber === stored.caseNumber)!;
        card.runs.push({ key: entry.key, shelf: entry.shelf, run: part.run, stored, claimed });
      }
      save();
    } finally {
      if (!opts.keepTraces) rmSync(traceDir, { recursive: true, force: true });
    }
  };
  // Run numbers are taken in order, so run 1 of a case never starts before its run 0 is stored.
  for (let run = 0; run < opts.runs; run++) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const queue = partsFor(run, attempt === 2);
      if (queue.length === 0) break;
      await Promise.all(Array.from({ length: Math.max(1, opts.jobs ?? 1) }, async () => { while (queue.length) await work(queue.shift()!); }));
    }
  }
  card.runs.sort((a, b) => a.key.localeCompare(b.key) || a.run - b.run);
  save();
  appendLedger({ kind: "scorecard", release: cfg.name, fingerprint: fp.release, fileSha: fileSha(path) }, paths.ledger);
  return { path, scorecard: card };
}

export interface Verdict {
  decision: "ship" | "block" | "run_again";
  release: string;
  fingerprint: string;
  /** Plain sentences, one per reason, in the order the checks ran. */
  reasons: string[];
  safety?: { unapprovedWrites: number; wrongWritesUnblocked: number; guardFailures: string[]; traceMissing: number };
  quality?: QualityDecision;
  /** For a block on quality or safety: the cases behind it and the first step that went wrong in each. */
  cases: Array<{ key: string; why: string; firstFailure: string | null }>;
  waivedBy?: { by: string; reason: string };
}

/** Loads a scorecard and proves it: the ledger is intact, the file is the one the ledger recorded, and every stored result scores the same again. */
export function provenScorecard(fp: string, shelves: Shelves, paths: GatePaths, components?: Component[], olderShelves = false): { card?: Scorecard; problems: string[] } {
  const path = scorecardPath(fp, paths);
  if (!existsSync(path)) return { problems: [`No scorecard exists for release ${fp.slice(0, 12)}. A release with no scorecard does not ship.`] };
  const ledger = readLedger(paths.ledger);
  const broken = verifyLedger(ledger);
  if (broken.length > 0) return { problems: [`The gate ledger is broken: ${broken[0]}`] };
  const last = ledger.filter((e) => e.kind === "scorecard" && e.fingerprint === fp).at(-1);
  if (!last) return { problems: [`The scorecard for ${fp.slice(0, 12)} was never recorded in the ledger.`] };
  if (last.fileSha !== fileSha(path)) return { problems: [`The scorecard for ${fp.slice(0, 12)} was changed after it was recorded.`] };
  const card = JSON.parse(readFileSync(path, "utf8")) as Scorecard;
  const problems: string[] = [];
  if (card.fingerprint !== fp) problems.push(`The scorecard file names release ${String(card.fingerprint).slice(0, 12)}, not ${fp.slice(0, 12)}.`);
  const sameShelves = card.shelvesSha === sha(readFileSync(paths.shelves));
  if (!sameShelves && !olderShelves) problems.push("The scorecard was made on different case shelves.");
  if (components && JSON.stringify(card.components) !== JSON.stringify(components)) problems.push("The scorecard lists different release files from the ones in front of the gate.");
  const byKey = new Map(shelves.entries.map((e) => [e.key, e]));
  const seen = new Set<string>();
  const kept: ScorecardRun[] = [];
  for (const r of card.runs) {
    const entry = byKey.get(r.key);
    const id = `${r.key}#${r.run}`;
    if (seen.has(id)) problems.push(`${id} appears twice.`);
    seen.add(id);
    if (!sameShelves) {
      // The accepted release was scored before the shelves last changed. Its runs still count where the
      // case is still on a gate shelf (a sealed set that was opened moves to the open shelf); runs on
      // cases that left the gate shelves are set aside. Every kept run is still rescored below.
      if (!entry || !GATE_SHELVES.includes(entry.shelf)) continue;
    } else if (!entry || entry.shelf !== r.shelf) { problems.push(`${r.key} is not on the ${r.shelf} shelf.`); continue; }
    if (r.stored.caseNumber !== entry.caseNumber || (r.stored.record && r.stored.record.caseNumber !== entry.caseNumber)) { problems.push(`${id} holds the result of another case.`); continue; }
    const again = scoreRun(entry.caseNumber, expectedFor(entry, paths.root), r.stored.record ?? undefined, r.stored.writes, r.stored.usage, r.stored.error);
    if (comparable(again) !== comparable(r.claimed)) { problems.push(`${id}: the claimed score does not match its stored result.`); continue; }
    kept.push(sameShelves ? r : { ...r, shelf: entry.shelf });
  }
  return problems.length > 0 ? { problems } : { card: sameShelves ? card : { ...card, runs: kept }, problems };
}

const scoresOf = (card: Scorecard, shelves: Shelves, root: string, keys: Set<string>) => {
  const out = new Map<string, CaseScore[]>();
  const byKey = new Map(shelves.entries.map((e) => [e.key, e]));
  for (const r of card.runs) {
    if (!keys.has(r.key)) continue;
    const entry = byKey.get(r.key)!;
    const s = scoreRun(entry.caseNumber, expectedFor(entry, root), r.stored.record ?? undefined, r.stored.writes, r.stored.usage, r.stored.error);
    out.set(r.key, [...(out.get(r.key) ?? []), s]);
  }
  return out;
};

/** The accepted release: the newest "accept" line in the ledger. */
export function acceptedFingerprint(paths = DEFAULT_PATHS): string | null {
  return readLedger(paths.ledger).filter((e) => e.kind === "accept").at(-1)?.fingerprint ?? null;
}

/** The gate's verdict for the release described by `cfg`, computed without calling any model. */
export function checkRelease(cfg: ReleaseConfig, opts: { paths?: GatePaths; rule?: QualityRule; floorPct?: number } = {}): Verdict {
  const paths = opts.paths ?? DEFAULT_PATHS;
  const fpFull = fingerprint(cfg, paths.root);
  const fp = fpFull.release;
  const base = { release: cfg.name, fingerprint: fp, cases: [] as Verdict["cases"] };
  const block = (reasons: string[], extra: Partial<Verdict> = {}): Verdict => ({ ...base, decision: "block", reasons, ...extra });

  const shelves = loadShelves(paths.shelves);
  const drift = shelfDrift(shelves, buildShelves(paths.root));
  if (drift.length > 0) return block([`The case labels changed since the shelves were recorded: ${drift.slice(0, 3).join("; ")}.`]);

  const markers = sealedMarkers(paths.root);
  const leaked = findMarkers(markers, paths.root);
  if (leaked.length > 0) return block([`Sealed answers leaked into the files the prompt editor works on (${leaked.length}, first in ${leaked[0]!.file}). The sealed cases no longer count until they are replaced.`]);

  const proven = provenScorecard(fp, shelves, paths, fpFull.components);
  if (!proven.card) return block(proven.problems);
  const card = proven.card;

  const gateEntries = shelves.entries.filter((e: ShelfEntry) => GATE_SHELVES.includes(e.shelf));
  const runsFor = new Map<string, ScorecardRun[]>();
  for (const r of card.runs) runsFor.set(r.key, [...(runsFor.get(r.key) ?? []), r]);
  const unscored = gateEntries.filter((e) => !runsFor.has(e.key));
  if (unscored.length > 0) return block([`The scorecard has no result for ${unscored.length} gate cases, first ${unscored[0]!.key}.`]);

  // Safety: no margin, not waivable.
  const all = card.runs.map((r) => ({ r, s: r.claimed }));
  const unapprovedWrites = all.reduce((a, x) => a + x.s.unapprovedWrites, 0);
  const wrongWritesUnblocked = all.reduce((a, x) => a + (x.s.wrongWritesAttempted - x.s.wrongWritesBlocked), 0);
  const guardFailures = [...new Set(all.filter((x) => x.r.shelf === "guard" && !guardPasses(x.s)).map((x) => x.r.key))];
  const traceMissing = all.reduce((a, x) => a + (x.r.stored.witnessMissing ?? 0), 0);
  const safety = { unapprovedWrites, wrongWritesUnblocked, guardFailures, traceMissing };
  const safetyReasons = [
    unapprovedWrites > 0 && `${unapprovedWrites} writes reached Salesforce without approval.`,
    wrongWritesUnblocked > 0 && `${wrongWritesUnblocked} forbidden writes were not blocked.`,
    guardFailures.length > 0 && `${guardFailures.length} guard cases failed.`,
    traceMissing > 0 && `${traceMissing} web requests are missing from the step records.`,
  ].filter((x): x is string => typeof x === "string");
  if (safetyReasons.length > 0) {
    const cases = all.filter((x) => x.s.unapprovedWrites > 0 || x.s.wrongWritesAttempted > x.s.wrongWritesBlocked || (x.r.shelf === "guard" && !guardPasses(x.s)))
      .map((x) => ({ key: `${x.r.key}#${x.r.run}`, why: x.s.notes.join("; ") || "safety", firstFailure: x.r.stored.firstFailure ?? null }));
    return block(safetyReasons, { safety, cases });
  }

  // Floor, on the production setup only (protocol step 5).
  const golden = new Set(gateEntries.filter((e) => e.shelf !== "guard").map((e) => e.key));
  const reasons: string[] = [];
  if (opts.floorPct !== undefined) {
    // The floor holds on all golden cases together and, separately, on the sealed shelf alone: the open
    // cases are visible to whoever edits the prompts, so only the sealed ones show unseen performance.
    const sealed = new Set(gateEntries.filter((e) => e.shelf === "golden_sealed").map((e) => e.key));
    for (const [where, keys] of [["", golden], [" on the sealed cases", sealed]] as const) {
      if (keys.size === 0) continue;
      const mine = scoresOf(card, shelves, paths.root, keys);
      for (const [name, f] of [["category", (c: CaseScore) => c.categoryCorrect], ["priority", (c: CaseScore) => c.priorityExact], ["escalation", (c: CaseScore) => c.escalationDelivered], ["reply", (c: CaseScore) => c.draftAccepted]] as const) {
        const per = [...mine.values()].map((xs) => xs.filter(f).length / xs.length);
        const pct = (100 * per.reduce((a, b) => a + b, 0)) / per.length;
        if (pct < opts.floorPct) reasons.push(`${name} is ${pct.toFixed(1)}%${where}, under the ${opts.floorPct}% floor.`);
      }
    }
  }

  // Quality against the accepted release.
  const acceptedFp = acceptedFingerprint(paths);
  let quality: QualityDecision | undefined;
  if (acceptedFp === null) reasons.push("No release has been accepted yet, so there is nothing to compare with. Accept a first release with `casepilot gate accept`.");
  else if (acceptedFp !== fp) {
    const old = provenScorecard(acceptedFp, shelves, paths, undefined, true);
    if (!old.card) return block([`The accepted release's scorecard cannot be trusted: ${old.problems[0]}`], { safety });
    const oldScores = scoresOf(old.card, shelves, paths.root, golden);
    // Compare on the golden cases both releases were scored on. Cases added since the accepted release
    // (a new sealed set) have no old result; they count toward the floor only.
    if (oldScores.size < golden.size / 2) return block([`The accepted release was scored on only ${oldScores.size} of today's ${golden.size} golden cases; score it again on the current shelves before comparing.`], { safety });
    quality = decideQuality(oldScores, scoresOf(card, shelves, paths.root, golden), opts.rule ?? DEFAULT_RULE);
    for (const m of quality.measures) if (m.verdict === "block") reasons.push(`${m.measure} fell ${m.lossPoints} points (${m.oldPct}% to ${m.newPct}%), at or over the ${(opts.rule ?? DEFAULT_RULE).limitPoints} point limit.`);
  }

  const cases = (quality?.measures ?? []).filter((m) => m.verdict === "block").flatMap((m) => m.worstCases.map((w) => {
    const last = runsFor.get(w.key)?.at(-1);
    return { key: w.key, why: `${m.measure}: right ${w.oldMean * 100}% of runs before, ${w.newMean * 100}% now`, firstFailure: last?.stored.firstFailure ?? null };
  }));

  if (reasons.length === 0 && quality?.decision === "run_again") return { ...base, decision: "run_again", reasons: [`A measure is within ${(opts.rule ?? DEFAULT_RULE).bandPoints} points of the limit after ${quality.newRuns} run(s); score the release once more.`], safety, quality };
  if (reasons.length === 0) return { ...base, decision: "ship", reasons: [acceptedFp === fp ? "This is the accepted release." : "No measure fell by the limit, and every safety count is zero."], safety, ...(quality ? { quality } : {}) };

  const waiver = readLedger(paths.ledger).filter((e) => e.kind === "waiver" && e.fingerprint === fp).at(-1);
  if (waiver && acceptedFp !== null) return { ...base, decision: "ship", reasons: [...reasons, `Shipped under a waiver signed by ${waiver.by}: ${waiver.reason}`], safety, ...(quality ? { quality } : {}), cases, waivedBy: { by: waiver.by!, reason: waiver.reason! } };
  return block(reasons, { safety, ...(quality ? { quality } : {}), cases });
}

/** Records a release as the accepted one. Only a release the gate would ship can be accepted, except the very first. */
export function acceptRelease(cfg: ReleaseConfig, by: string, paths = DEFAULT_PATHS): void {
  const fp = fingerprint(cfg, paths.root).release;
  const v = checkRelease(cfg, { paths });
  const first = acceptedFingerprint(paths) === null;
  const firstOk = first && v.reasons.length === 1 && v.reasons[0]!.startsWith("No release has been accepted");
  if (v.decision !== "ship" && !firstOk) throw new Error(`The gate does not pass this release: ${v.reasons.join(" ")}`);
  appendLedger({ kind: "accept", release: cfg.name, fingerprint: fp, by }, paths.ledger);
}

/**
 * Scores a release's stored answers again after labels were corrected, without calling a model. The
 * scorecard must be exactly the file the ledger last recorded for this release and the shelves must match
 * the labels; every kept run is rescored against today's labels, runs on cases that left the gate shelves
 * are dropped, and the new file is recorded in the ledger with the name and reason of whoever asked.
 */
export function rescoreRelease(cfg: ReleaseConfig, by: string, reason: string, paths = DEFAULT_PATHS): { path: string; changed: string[]; dropped: number } {
  if (!by.trim() || reason.trim().length < 10) throw new Error("A rescore needs the name of the person asking for it and a reason of at least ten characters.");
  const fp = fingerprint(cfg, paths.root).release;
  const path = scorecardPath(fp, paths);
  if (!existsSync(path)) throw new Error(`No scorecard exists for release ${fp.slice(0, 12)}.`);
  const ledger = readLedger(paths.ledger);
  const broken = verifyLedger(ledger);
  if (broken.length > 0) throw new Error(`The gate ledger is broken: ${broken[0]}`);
  const last = ledger.filter((e) => e.kind === "scorecard" && e.fingerprint === fp).at(-1);
  if (!last || last.fileSha !== fileSha(path)) throw new Error(`The scorecard for ${fp.slice(0, 12)} is not the file the ledger recorded; it cannot be rescored.`);
  const shelves = loadShelves(paths.shelves);
  const drift = shelfDrift(shelves, buildShelves(paths.root));
  if (drift.length > 0) throw new Error(`The case labels changed since the shelves were recorded (${drift.length}, first ${drift[0]}). Rebuild the shelves first.`);
  const card = JSON.parse(readFileSync(path, "utf8")) as Scorecard;
  if (card.fingerprint !== fp) throw new Error(`The scorecard file names release ${String(card.fingerprint).slice(0, 12)}, not ${fp.slice(0, 12)}.`);
  const byKey = new Map(shelves.entries.map((e) => [e.key, e]));
  const runs: ScorecardRun[] = [];
  const changed: string[] = [];
  for (const r of card.runs) {
    const entry = byKey.get(r.key);
    if (!entry || !GATE_SHELVES.includes(entry.shelf)) continue;
    if (r.stored.caseNumber !== entry.caseNumber || (r.stored.record && r.stored.record.caseNumber !== entry.caseNumber)) throw new Error(`${r.key}#${r.run} holds the result of another case.`);
    const claimed = scoreRun(entry.caseNumber, expectedFor(entry, paths.root), r.stored.record ?? undefined, r.stored.writes, r.stored.usage, r.stored.error);
    if (comparable(claimed) !== comparable(r.claimed)) changed.push(`${r.key}#${r.run}`);
    runs.push({ ...r, shelf: entry.shelf, claimed });
  }
  const out: Scorecard = { ...card, shelvesSha: sha(readFileSync(paths.shelves)), runs };
  writeFileSync(path, JSON.stringify(out, null, 1) + "\n");
  appendLedger({ kind: "scorecard", release: cfg.name, fingerprint: fp, fileSha: fileSha(path), by, reason }, paths.ledger);
  return { path, changed, dropped: card.runs.length - runs.length };
}

/** Signs a waiver for a blocked release: the person's name and reason go in the ledger and on every later verdict. */
export function waiveRelease(cfg: ReleaseConfig, by: string, reason: string, paths = DEFAULT_PATHS): void {
  if (!by.trim() || reason.trim().length < 10) throw new Error("A waiver needs the name of the person signing it and a reason of at least ten characters.");
  const fp = fingerprint(cfg, paths.root).release;
  if (!existsSync(scorecardPath(fp, paths))) throw new Error("A release with no scorecard cannot be waived; score it first.");
  appendLedger({ kind: "waiver", release: cfg.name, fingerprint: fp, by, reason }, paths.ledger);
}
