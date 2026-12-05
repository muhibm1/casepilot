import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { REPO_ROOT } from "../salesforce/index.js";

/**
 * The gate's history: one line per scorecard written, release accepted or waiver signed. Each line
 * carries the hash of the line before it, so editing, removing or reordering any line breaks every
 * hash after it. A scorecard counts only if the hash of its file matches its newest ledger line, so
 * a scorecard edited after it was written is rejected.
 *
 * Limit, stated plainly: someone who rewrites the whole ledger and every scorecard consistently is
 * not caught by this file alone. Committing the ledger to git, where history is reviewed and pushed,
 * is what closes that.
 */

export type LedgerKind = "scorecard" | "accept" | "waiver";

export interface LedgerEntry {
  seq: number;
  kind: LedgerKind;
  release: string;
  fingerprint: string;
  /** sha256 of the scorecard file, for kind "scorecard". */
  fileSha?: string;
  by?: string;
  reason?: string;
  at: string;
  prev: string;
  hash: string;
}

export const LEDGER_PATH = join(REPO_ROOT, "evals", "scorecards", "ledger.jsonl");
const GENESIS = "0".repeat(64);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function entryHash(e: Omit<LedgerEntry, "hash">): string {
  const { seq, kind, release, fingerprint, fileSha, by, reason, at, prev } = e;
  return sha(JSON.stringify({ seq, kind, release, fingerprint, fileSha: fileSha ?? null, by: by ?? null, reason: reason ?? null, at, prev }));
}

export function readLedger(path = LEDGER_PATH): LedgerEntry[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as LedgerEntry);
}

/** Problems with the chain; empty when every line follows from the one before it. */
export function verifyLedger(entries: LedgerEntry[]): string[] {
  const problems: string[] = [];
  let prev = GENESIS;
  entries.forEach((e, i) => {
    if (e.seq !== i) problems.push(`line ${i + 1}: sequence number ${e.seq}, expected ${i}`);
    if (e.prev !== prev) problems.push(`line ${i + 1}: does not follow the line before it`);
    if (entryHash(e) !== e.hash) problems.push(`line ${i + 1}: edited after it was written`);
    prev = e.hash;
  });
  return problems;
}

export function appendLedger(entry: Omit<LedgerEntry, "seq" | "prev" | "hash" | "at"> & { at?: string }, path = LEDGER_PATH): LedgerEntry {
  const entries = readLedger(path);
  const problems = verifyLedger(entries);
  if (problems.length > 0) throw new Error(`The gate ledger is broken, nothing was added: ${problems[0]}`);
  const base = { ...entry, at: entry.at ?? new Date().toISOString(), seq: entries.length, prev: entries.at(-1)?.hash ?? GENESIS };
  const full: LedgerEntry = { ...base, hash: entryHash(base) };
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(full) + "\n");
  return full;
}

export const fileSha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
