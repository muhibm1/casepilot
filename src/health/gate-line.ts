import { existsSync } from "node:fs";
import { readLedger, verifyLedger, type LedgerEntry } from "../gate/ledger.js";
import { dayLabel } from "./load.js";

/**
 * The release gate's newest history line, in one plain sentence, for the health page. Reads the
 * gate's hash-chained ledger and nothing else; returns null when the ledger does not exist yet.
 */
export function ledgerLine(fingerprint: string | null, path: string): string | null {
  if (!existsSync(path)) return null;
  let entries: LedgerEntry[];
  try { entries = readLedger(path); } catch { return "The gate history file could not be read."; }
  if (entries.length === 0) return "The gate history file is empty.";
  const broken = verifyLedger(entries);
  const mine = fingerprint ? entries.filter((e) => e.fingerprint === fingerprint).at(-1) : undefined;
  const e = mine ?? entries.at(-1)!;
  const who = e.release === "" ? "a release" : `release ${e.release}`;
  const about = mine ? "this release" : `${who} (${e.fingerprint.slice(0, 12)}), not the one in use,`;
  const when = Number.isFinite(Date.parse(e.at)) ? dayLabel(Date.parse(e.at)) : "an unknown date";
  const text = e.kind === "scorecard" ? `Gate history: a scorecard for ${about} was recorded on ${when}.`
    : e.kind === "accept" ? `Gate history: ${about} was accepted by ${e.by ?? "someone"} on ${when}.`
    : `Gate history: a waiver for ${about} was signed by ${e.by ?? "someone"} on ${when}. Reason given: ${e.reason ?? "none"}`;
  return broken.length > 0 ? `${text} Warning: the history fails its own check (${broken[0]}).` : text;
}
