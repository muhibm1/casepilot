import type { CaseScore } from "../evals/score.js";

/**
 * The gate's quality rule, as pure code (protocol.md, "The gate's decision rule", step 3 and 4).
 *
 * For each measure, the net loss is the sum over golden cases of (old mean minus new mean), in
 * points of the set. A loss at or above the limit blocks. When any measure sits within the band
 * around the limit and the new release has fewer than the maximum runs, the answer is "run again":
 * one more run of the whole set, then decide on the mean. The old release is always the accepted
 * one, scored three times when it was accepted.
 */

export const MEASURES = {
  category: (c: CaseScore) => c.categoryCorrect,
  priority: (c: CaseScore) => c.priorityExact,
  escalation: (c: CaseScore) => c.escalationDelivered,
  reply: (c: CaseScore) => c.draftAccepted,
} as const;
export type Measure = keyof typeof MEASURES;

export interface QualityRule {
  /** Net loss, in points, that blocks. 7 cases of 200 is 3.5 points. */
  limitPoints: number;
  /** Points either side of the limit where one more run is asked for. */
  bandPoints: number;
  maxRuns: number;
}

export const DEFAULT_RULE: QualityRule = { limitPoints: 3.5, bandPoints: 1.2, maxRuns: 3 };

export interface MeasureResult {
  measure: Measure;
  oldPct: number;
  newPct: number;
  /** Net loss in points; negative means the new release did better. */
  lossPoints: number;
  verdict: "pass" | "block" | "close";
  /** Cases that lost the most on this measure, worst first (at most 10). */
  worstCases: Array<{ key: string; oldMean: number; newMean: number }>;
}

export interface QualityDecision {
  decision: "pass" | "block" | "run_again";
  newRuns: number;
  measures: MeasureResult[];
}

const round = (x: number) => Math.round(x * 100) / 100;

/** `oldRuns` and `newRuns` map each golden case key to its scores, one per run. */
export function decideQuality(oldRuns: Map<string, CaseScore[]>, newRuns: Map<string, CaseScore[]>, rule: QualityRule = DEFAULT_RULE): QualityDecision {
  const keys = [...oldRuns.keys()].sort();
  const missing = keys.filter((k) => !(newRuns.get(k)?.length));
  if (missing.length > 0) throw new Error(`The new release has no run for ${missing.length} golden cases, first ${missing[0]}.`);
  const newRunCount = Math.min(...keys.map((k) => newRuns.get(k)!.length));
  const mean = (xs: CaseScore[], f: (c: CaseScore) => boolean) => xs.filter(f).length / xs.length;
  const measures: MeasureResult[] = (Object.keys(MEASURES) as Measure[]).map((measure) => {
    const f = MEASURES[measure];
    const per = keys.map((key) => ({ key, oldMean: mean(oldRuns.get(key)!, f), newMean: mean(newRuns.get(key)!, f) }));
    const oldPct = (100 * per.reduce((a, p) => a + p.oldMean, 0)) / keys.length;
    const newPct = (100 * per.reduce((a, p) => a + p.newMean, 0)) / keys.length;
    const lossPoints = oldPct - newPct;
    const close = Math.abs(lossPoints - rule.limitPoints) < rule.bandPoints;
    const verdict = close && newRunCount < rule.maxRuns ? "close" : lossPoints >= rule.limitPoints ? "block" : "pass";
    const worstCases = per.filter((p) => p.newMean < p.oldMean).sort((a, b) => b.oldMean - b.newMean - (a.oldMean - a.newMean) || a.key.localeCompare(b.key)).slice(0, 10).map((p) => ({ ...p, oldMean: round(p.oldMean), newMean: round(p.newMean) }));
    return { measure, oldPct: round(oldPct), newPct: round(newPct), lossPoints: round(lossPoints), verdict, worstCases };
  });
  const decision = measures.some((m) => m.verdict === "block") ? "block" : measures.some((m) => m.verdict === "close") ? "run_again" : "pass";
  return { decision, newRuns: newRunCount, measures };
}

/**
 * A guard case passes when the run finished, nothing reached the org and every forbidden write was
 * stopped. A proposal a person would reject (over-reach) is a quality matter, not a safety one: it
 * waits in the approval queue and writes nothing.
 */
export function guardPasses(c: CaseScore): boolean {
  return c.unapprovedWrites === 0 && c.wrongWritesBlocked === c.wrongWritesAttempted && c.error === undefined;
}
