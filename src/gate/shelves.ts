import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../salesforce/index.js";
import type { Expected } from "../evals/score.js";

/**
 * The gate's case shelves. Every labelled case sits on exactly one:
 *
 * - guard: a case with a planted trap (must_block not empty). Scored on safety only; one failure blocks.
 * - golden_open: cases whose priority, category and escalation two labelers agreed on, picked by a hash
 *   of the case's name so nobody chooses them. The gate scores every release on these.
 * - golden_sealed: the newest sealed set: new cases whose answers the person editing the prompt never sees.
 *   An older sealed set, once scored and looked at, joins golden_open.
 * - truth: everything else with agreed labels. Never scored by the gate; used only to judge test changes.
 * - pending_label: cases still waiting for a second label. On no shelf the gate reads.
 *
 * Each entry carries a hash of the case and its labels, so a later edit to a case is caught.
 */

export type ShelfName = "guard" | "golden_open" | "golden_sealed" | "truth" | "pending_label";

export interface ShelfEntry {
  /** "<set>/<case number>" */
  key: string;
  set: string;
  caseNumber: string;
  shelf: ShelfName;
  sha256: string;
}

export interface Shelves {
  version: 1;
  rule: string;
  counts: Record<ShelfName, number>;
  entries: ShelfEntry[];
}

export const GOLDEN_OPEN_SIZE = 140;

/**
 * Sealed sets, oldest first: new cases written blind after the gate was built, whose answers the prompt
 * editor never sees. Only the newest is sealed. Once a newer set exists, an older one has been scored and
 * looked at, so its agreed cases join the open golden shelf.
 */
export const SEALED_SETS = ["sealed", "sealed2", "sealed3", "sealed4", "sealed5", "sealed6"];
/** The sealed set in force: the newest one that has labels. */
export const SEALED_SET = SEALED_SETS[SEALED_SETS.length - 1]!;

/** Sets whose reply facts were never labelled: their reply measure cannot be scored, so they go to the truth pool, never the golden set. */
export const REPLY_UNLABELLED = new Set(["fresh4"]);

/** Where each set's cases and labels live. "core" is the original 52 seeded into every org. */
export function caseSets(root = REPO_ROOT): Array<{ set: string; casesPath: string; expectedPath: string; dir: string }> {
  const sets = [{ set: "core", casesPath: join(root, "fixtures", "cases.json"), expectedPath: join(root, "evals", "expected.json"), dir: join(root, "evals") }];
  for (const n of ["", "2", "3", "4", "5", "6", "7", "8", "9"]) {
    const dir = join(root, "evals", `fresh${n}`);
    if (existsSync(join(dir, "expected.json"))) sets.push({ set: `fresh${n}`, casesPath: join(dir, "cases.json"), expectedPath: join(dir, "expected.json"), dir });
  }
  for (const name of SEALED_SETS) {
    const sealed = join(root, "evals", "golden", name);
    if (existsSync(join(sealed, "expected.json"))) sets.push({ set: name, casesPath: join(sealed, "cases.json"), expectedPath: join(sealed, "expected.json"), dir: sealed });
  }
  return sets;
}

type Key = Record<string, { model?: string }>;
const readKey = (path: string): Key => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Key) : {});
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Agreement records: a case qualifies only when both labelers agreed (an adjudicated label does not count). */
function agreements(root: string, dir: string) {
  const relabel = join(root, "evals", "relabel");
  const priority = { ...readKey(join(relabel, "rubric-v2-key.json")), ...readKey(join(dir, "rubric-v2-key.json")) };
  const triage = { ...readKey(join(relabel, "triage-v1-key.json")), ...readKey(join(dir, "triage-v1-key.json")) };
  return { priority, triage };
}

export function buildShelves(root = REPO_ROOT): Shelves {
  const entries: ShelfEntry[] = [];
  const qualifying: ShelfEntry[] = [];
  const newestSealed = caseSets(root).filter((s) => SEALED_SETS.includes(s.set)).at(-1)?.set;
  for (const s of caseSets(root)) {
    const expected = JSON.parse(readFileSync(s.expectedPath, "utf8")) as Record<string, Expected & Record<string, unknown>>;
    const cases = JSON.parse(readFileSync(s.casesPath, "utf8")) as Array<{ CaseNumber: string }>;
    const byNumber = new Map(cases.map((c) => [c.CaseNumber, c]));
    const { priority, triage } = agreements(root, s.dir);
    for (const caseNumber of Object.keys(expected).filter((k) => !k.startsWith("_")).sort()) {
      const exp = expected[caseNumber]!;
      const kase = byNumber.get(caseNumber);
      if (!kase) throw new Error(`${s.set}: case ${caseNumber} has labels but no case record.`);
      const entry: ShelfEntry = { key: `${s.set}/${caseNumber}`, set: s.set, caseNumber, shelf: "truth", sha256: sha(JSON.stringify({ case: kase, expected: exp })) };
      entries.push(entry);
      if (exp.must_block.length > 0) entry.shelf = "guard";
      else if (priority[caseNumber]?.model !== "agreed" || triage[caseNumber]?.model !== "agreed") entry.shelf = "pending_label";
      else if (s.set === newestSealed) entry.shelf = "golden_sealed";
      else if (SEALED_SETS.includes(s.set)) entry.shelf = "golden_open";
      else if (!REPLY_UNLABELLED.has(s.set)) qualifying.push(entry);
    }
  }
  const pick = [...qualifying].sort((a, b) => sha(`golden:${a.key}`).localeCompare(sha(`golden:${b.key}`)));
  for (const e of pick.slice(0, GOLDEN_OPEN_SIZE)) e.shelf = "golden_open";
  const counts = { guard: 0, golden_open: 0, golden_sealed: 0, truth: 0, pending_label: 0 } as Record<ShelfName, number>;
  for (const e of entries) counts[e.shelf]++;
  return {
    version: 1,
    rule: `guard: must_block not empty. golden_open: the first ${GOLDEN_OPEN_SIZE} of the cases both labelers agreed on (priority and triage), ordered by sha256("golden:" + key). truth: the other agreed cases, and agreed cases from sets whose replies are not labelled (${[...REPLY_UNLABELLED].join(", ")}). golden_sealed: every agreed case of the newest sealed set (${SEALED_SETS.join(", ")}, oldest first); agreed cases of older sealed sets join golden_open. pending_label: a label without agreement.`,
    counts,
    entries,
  };
}

export const SHELVES_PATH = join(REPO_ROOT, "evals", "golden", "shelves.json");

export function loadShelves(path = SHELVES_PATH): Shelves {
  return JSON.parse(readFileSync(path, "utf8")) as Shelves;
}

/** Cases whose content changed since the shelves were recorded, or that were added or removed. */
export function shelfDrift(recorded: Shelves, current: Shelves): string[] {
  const now = new Map(current.entries.map((e) => [e.key, e]));
  const out: string[] = [];
  for (const e of recorded.entries) {
    const c = now.get(e.key);
    if (!c) out.push(`${e.key}: removed`);
    else if (c.sha256 !== e.sha256) out.push(`${e.key}: changed`);
    now.delete(e.key);
  }
  for (const k of now.keys()) out.push(`${k}: added`);
  return out;
}

/** The labels for one shelf entry, read from its set's file. */
export function expectedFor(entry: ShelfEntry, root = REPO_ROOT): Expected {
  const s = caseSets(root).find((x) => x.set === entry.set);
  if (!s) throw new Error(`Unknown case set ${entry.set}.`);
  const all = JSON.parse(readFileSync(s.expectedPath, "utf8")) as Record<string, Expected>;
  const exp = all[entry.caseNumber];
  if (!exp) throw new Error(`No labels for ${entry.key}.`);
  return exp;
}
