// Release gate study (phase 0). Uses no model and no network.
// Part A reads stored per-case results from November and counts how many cases changed between
// releases. Part B simulates the gate's decision rule on made-up releases whose true quality is known,
// to choose the golden set size and the block limit before any live run.
// Run: node scripts/gate-study/study.mjs [--trials 3000] [--out evals/gate-study]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const TRIALS = Number(opt("--trials", "3000"));
const OUT = opt("--out", "evals/gate-study");
const SEED = 20261202;

// ---------- Part A: stored results ----------
const R = "evals/results/";
const load = (f) => JSON.parse(readFileSync(R + f, "utf8"));
const MEASURES = ["categoryCorrect", "priorityExact", "escalateCorrect", "draftAccepted"];
// kind "small": the second release changed little (wording tweaks), so most flips are run to run noise.
// kind "large": a real instruction change; flips are effect plus noise.
const PAIRS = [
  ["2026-11-09-cli-sonnet-dev-before-playbook.json", "2026-11-09-cli-sonnet-dev-playbook.json", "large", "playbook added to the prompt"],
  ["2026-11-09-cli-sonnet-dev-playbook.json", "2026-11-09-cli-sonnet-dev-frozen.json", "small", "prompt refined on the tuning half"],
  ["2026-11-09-cli-sonnet-dev-frozen.json", "2026-11-09-cli-sonnet-dev-fresh2-frozen.json", "small", "prompt refined on the second tuning half"],
  ["2026-11-09-cli-sonnet-heldout-playbook.json", "2026-11-09-cli-sonnet-heldout-frozen.json", "small", "same change as row 2, held-out cases"],
  ["2026-11-09-cli-sonnet-fresh2-tuning-before.json", "2026-11-09-cli-sonnet-fresh2-tuning-frozen.json", "small", "same change as row 3, tuning cases"],
  ["2026-11-08-cli-sonnet.json", "2026-11-16-cli-sonnet-real-org.json", "large", "playbook and fixes, then real org"],
  ["2026-11-16-cli-sonnet-real-org.json", "2026-11-17-cli-sonnet-real-org-rubric.json", "large", "written priority rubric"],
];
const pairRows = [];
let smallFlips = 0, smallSlots = 0;
for (const [a, b, kind, what] of PAIRS) {
  const A = load(a), B = load(b);
  const bm = new Map(B.scores.map((s) => [s.caseNumber, s]));
  const row = { from: a, to: b, kind, what, cases: 0, measures: {} };
  for (const m of MEASURES) row.measures[m] = { lost: 0, gained: 0 };
  for (const s of A.scores) {
    const t = bm.get(s.caseNumber);
    if (!t) continue;
    row.cases++;
    for (const m of MEASURES) {
      if (s[m] && !t[m]) row.measures[m].lost++;
      if (!s[m] && t[m]) row.measures[m].gained++;
    }
  }
  if (kind === "small") {
    smallSlots += row.cases * MEASURES.length;
    for (const m of MEASURES) smallFlips += row.measures[m].lost + row.measures[m].gained;
  }
  pairRows.push(row);
}
const observedFlipRate = smallFlips / smallSlots; // upper bound on pure noise: these pairs also hold small real effects

// ---------- Part B: simulation ----------
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rand = rng(SEED);
const BASE = 0.95; // expected accuracy per measure on the current release (fresh9 scored 97.5%; dev sets 90 to 98%)

/** One measure's per-case chance of being right, built so two identical runs differ on a share q of cases. */
function makeCases(n, q) {
  const stableFlip = 2 * 0.995 * 0.005;
  const b = Math.max(0, (q - stableFlip) / (0.4667 - stableFlip)); // share of borderline cases
  const p = new Float64Array(n);
  const nb = Math.round(b * n);
  for (let i = 0; i < nb; i++) p[i] = 0.3 + 0.4 * rand();
  const borderMass = nb ? Array.from(p.slice(0, nb)).reduce((x, y) => x + y, 0) : 0;
  const stableRight = Math.round(Math.min(n - nb, Math.max(0, BASE * n - borderMass)));
  for (let i = nb; i < n; i++) p[i] = i - nb < stableRight ? 0.995 : 0.005;
  return p;
}
/** Lowers expected accuracy by `drop` (share of cases) in one of three shapes. */
function harm(p, drop, mode) {
  const q = Float64Array.from(p); const n = q.length; let left = drop * n;
  if (left <= 0) return q;
  if (mode === "diffuse") {
    let lo = 0, hi = 1;
    for (let it = 0; it < 40; it++) { const d = (lo + hi) / 2; let s = 0; for (const x of p) s += x - Math.max(0, x - d); if (s < left) lo = d; else hi = d; }
    for (let i = 0; i < n; i++) q[i] = Math.max(0, p[i] - hi);
    return q;
  }
  const order = [...Array(n).keys()].filter((i) => p[i] > 0.2);
  if (mode === "fragile") order.sort((i, j) => p[i] - p[j]); // borderline cases break first
  else for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  for (const i of order) { if (left <= 0) break; const room = q[i] - 0.05; const take = Math.min(room, left); q[i] -= take; left -= take; }
  return q;
}
const run = (p) => p.map((x) => (rand() < x ? 1 : 0));

/**
 * The gate's quality check on one measure. Returns the estimated net loss in cases.
 * single: one run each side, net = losses minus gains.
 * mean: cases that differ are rerun `extra` more times on both sides; each side counts the mean of its runs.
 * majority: as mean, but each side counts the majority of its runs.
 */
function netLoss(pOld, pNew, rule, extra) {
  if (rule === "full" || rule === "seq") return fullRuns(pOld, pNew, rule, extra);
  const a = run(pOld), b = run(pNew); let net = 0, reruns = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (rule === "single") { net += a[i] - b[i]; continue; }
    let sa = a[i], sb = b[i];
    for (let k = 0; k < extra; k++) { sa += rand() < pOld[i] ? 1 : 0; sb += rand() < pNew[i] ? 1 : 0; }
    reruns += 2 * extra;
    if (rule === "mean") net += (sa - sb) / (extra + 1);
    else net += (sa * 2 > extra + 1 ? 1 : 0) - (sb * 2 > extra + 1 ? 1 : 0);
  }
  return { net, reruns };
}

/**
 * full: the old release was scored OLD_RUNS times once (its scorecard is reused for every change);
 * the new release is run `extra` times on every case. Net loss = sum of per-case mean differences,
 * which is unbiased for the true drop.
 * seq: like full, but the new release runs once, and runs again (up to `extra` times) only while its
 * estimate sits inside the band where the call is unclear. `reruns` counts extra whole-set runs times N.
 */
const OLD_RUNS = Number(opt("--old-runs", "5"));
let SEQ_BAND = [0, 0];
function meanRuns(p, k) { const m = new Float64Array(p.length); for (let r = 0; r < k; r++) for (let i = 0; i < p.length; i++) m[i] += (rand() < p[i] ? 1 : 0) / k; return m; }
function fullRuns(pOld, pNew, rule, extra) {
  const a = meanRuns(pOld, OLD_RUNS); const n = pOld.length;
  if (rule === "full") { const b = meanRuns(pNew, extra); let net = 0; for (let i = 0; i < n; i++) net += a[i] - b[i]; return { net, reruns: (extra - 1) * n }; }
  const sum = new Float64Array(n); let k = 0, net = 0;
  while (k < extra) {
    for (let i = 0; i < n; i++) sum[i] += rand() < pNew[i] ? 1 : 0; k++;
    net = 0; for (let i = 0; i < n; i++) net += a[i] - sum[i] / k;
    if (net / n < SEQ_BAND[0] || net / n > SEQ_BAND[1]) break;
  }
  return { net, reruns: (k - 1) * n };
}
const QS = (opt("--q", "0.02,0.04,0.06,0.08")).split(",").map(Number);
const NS = (opt("--n", "100,160,200,300")).split(",").map(Number);
const RULES = (opt("--rules", "single:0,mean:2,majority:2,mean:4,full:1,full:2,full:3,seq:3")).split(",").map((x) => { const [r, e] = x.split(":"); return [r, Number(e)]; });
const MODES = ["concentrated", "fragile", "diffuse"];
const HARM = Number(opt("--harm", "0.05")), SAFE = Number(opt("--safe", "0.015"));
const LIMITS = Array.from({ length: 41 }, (_, i) => i * 0.0025); // block when net loss share of N is above this

const grid = [];
for (const q of QS) for (const n of NS) for (const [rule, extra] of RULES) {
  const mid = (HARM + SAFE) / 2; SEQ_BAND = [mid - 0.012, mid + 0.012];
  // Collect net loss shares for: no change (all four measures), safe change, harmful change per mode.
  const nets = { none: [], safe: [], harm: {} }; let reruns = 0, runsCount = 0;
  for (const m of MODES) nets.harm[m] = [];
  for (let t = 0; t < TRIALS; t++) {
    const ps = MEASURES.map(() => makeCases(n, q));
    // No change: the largest of the four measures' net loss decides a block.
    // One decision = the four measures from shared runs of the agent, so a decision's reruns are the
    // most any one measure needed. Counted over every kind of change, in equal shares.
    const decide = (pick) => { let w = -1e9, most = 0; ps.forEach((p, j) => { const r = netLoss(p, pick(p, j), rule, extra); w = Math.max(w, r.net / n); most = Math.max(most, r.reruns); }); reruns += most; runsCount++; return w; };
    nets.none.push(decide((p) => p));
    // Safe change: one measure drops 1.5 points in a random shape, others unchanged.
    { const mode = MODES[t % 3]; nets.safe.push(decide((p, j) => (j === 0 ? harm(p, SAFE, mode) : p))); }
    for (const mode of MODES) nets.harm[mode].push(decide((p, j) => (j === 0 ? harm(p, HARM, mode) : p)));
  }
  // Pick the limit that maximises the worse of: harmful caught (worst shape) and safe passed.
  let best = null;
  for (const L of LIMITS) {
    const passNone = nets.none.filter((x) => x <= L).length / TRIALS;
    const passSafe = nets.safe.filter((x) => x <= L).length / TRIALS;
    const catchBy = Object.fromEntries(MODES.map((m) => [m, nets.harm[m].filter((x) => x > L).length / TRIALS]));
    const catchWorst = Math.min(...Object.values(catchBy));
    const score = Math.min(catchWorst, passSafe, passNone);
    if (!best || score > best.score) best = { limit: L, limitCases: +(L * n).toFixed(2), passNone, passSafe, catchBy, catchWorst, score };
  }
  const label = rule === "full" ? `full x${extra}` : rule === "seq" ? `seq upto${extra}` : rule + (extra ? `+${extra}` : "");
  // Whole-set runs of the new release per decision (the four measures share one run of the agent).
  const runsPerDecision = rule === "full" ? extra : rule === "seq" ? 1 + reruns / runsCount / n : 1 + reruns / runsCount / 2 / n;
  grid.push({ q, n, rule: label, ...best, rerunsPerMeasure: +(reruns / runsCount).toFixed(1), runsPerDecision: +runsPerDecision.toFixed(2) });
}

/** Chance of at most one wrong call in 12 when each call is right with chance a. */
const atMostOneWrong = (a) => a ** 12 + 12 * a ** 11 * (1 - a);

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "study.json"), JSON.stringify({ seed: SEED, trials: TRIALS, oldRuns: OLD_RUNS, base: BASE, harm: HARM, safe: SAFE, observedFlipRate, pairs: pairRows, grid }, null, 2));
const pct = (x) => `${(100 * x).toFixed(1)}%`;
const lines = [];
lines.push(`settings: trials ${TRIALS}, harm ${HARM}, safe ${SAFE}, old release runs ${OLD_RUNS}, seed ${SEED}`);
lines.push(`observed flip rate on small changes: ${pct(observedFlipRate)} (${smallFlips} of ${smallSlots} case-measures)`);
for (const r of pairRows) lines.push(`${r.kind.padEnd(5)} ${r.cases} cases ${r.what}: ` + MEASURES.map((m) => `${m.replace("Correct", "").replace("Exact", "").replace("Accepted", "")} -${r.measures[m].lost} +${r.measures[m].gained}`).join(", "));
lines.push("", "q     N    rule        limit(cases) catchWorst passSafe passNone P(<=1 wrong in 12) set-runs/decision");
for (const g of grid) lines.push(`${g.q.toFixed(2)}  ${String(g.n).padEnd(4)} ${g.rule.padEnd(11)} ${String(g.limitCases).padEnd(12)} ${pct(g.catchWorst).padEnd(10)} ${pct(g.passSafe).padEnd(8)} ${pct(g.passNone).padEnd(8)} ${pct(atMostOneWrong(g.score)).padEnd(18)} ${g.runsPerDecision}`);
writeFileSync(join(OUT, "study.txt"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
