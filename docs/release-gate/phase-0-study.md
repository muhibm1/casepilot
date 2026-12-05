# Release gate, phase 0: how big the test set must be

2 December 2026. No model was called for this study. It reads results already in the repository and runs
a simulation on a laptop.

## The short version

A release gate scores every change to CasePilot's instructions, rules or model on a fixed set of test
cases, and blocks the change if quality drops. The hard part is noise: run the same agent on the same case
twice and the answer sometimes changes. A gate has to tell a real drop from that noise.

This study answers three questions before any money or usage is spent on live runs.

1. **How noisy is CasePilot?** Between two November releases that differed only by small wording changes,
   about 5 in 100 case results changed (21 of 432). That is the most the run to run noise can be, because
   those releases also differed a little on purpose. A pilot will measure the true figure.
2. **What decision rule works?** Rerunning only the cases that changed, which the plan proposed, does not
   work. It hides drops that are spread thinly over many cases. What works is a sequential rule: run the
   new release on every case once, and only when the result sits close to the limit, run it again (at
   most three times in all).
3. **How many cases?** It depends on how big a drop counts as harmful.
   - A drop of **8 points or more** on any measure, against a harmless change of **under 1.5 points**:
     **200 cases** are enough. The gate makes the right call 97 to 98 times in 100, with about 1.1 runs
     of the set per decision.
   - A drop of **5 points or more**: about **300 cases** are needed, with about 1.4 runs of the set per
     decision, and even then the right call is 96 to 98 times in 100.

## What was simulated

Each simulated release has, for every case and every measure (category, priority, escalation, reply
accepted), a chance of being right. Most cases are right almost every time. A small share are
borderline and go either way. The share of borderline cases is set so that two identical runs differ on
2, 4, 6 or 8 cases in 100, which brackets the 5 in 100 seen in November.

A harmful change lowers the true score of one measure by 5 or 8 points, in one of three shapes:

- **concentrated**: a few cases that were always right now fail almost every time;
- **fragile**: the borderline cases break first;
- **diffuse**: every case gets a little less reliable.

A harmless change lowers one measure by 1.5 points. A no change release lowers nothing. For each set size
and rule, the limit is the one that makes the worst of those three numbers as high as possible: harmful
changes caught (worst shape), harmless changes passed, unchanged releases passed. The old release's
scorecard is made once and reused for every later change. Five runs per case were simulated; three give the same result within a point (`evals/gate-study/harm-8-old3/`), so three are used.

The full tables are in `evals/gate-study/harm-5/study.txt` and `evals/gate-study/harm-8/study.txt`.
The seed is fixed, so `node scripts/gate-study/study.mjs` with the same flags prints the same numbers.

## Key rows

Two identical runs differ on 4 or 6 cases in 100. Sequential rule, up to three runs of the new release.

| Harmful means | Cases | Noise | Harmful caught | Harmless passed | Runs per decision |
| --- | --- | --- | --- | --- | --- |
| 8 points | 200 | 4 in 100 | 98.0% | 99.9% | 1.06 |
| 8 points | 200 | 6 in 100 | 97.7% | 98.9% | 1.10 |
| 5 points | 200 | 6 in 100 | 91.6% | 91.3% | 1.59 |
| 5 points | 300 | 4 in 100 | 97.6% | 97.6% | 1.39 |
| 5 points | 300 | 6 in 100 | 96.8% | 96.0% | 1.48 |

The rule the plan first proposed (one run, then three tries of each changed case and keep the majority)
caught under 60% of harmful changes at every size. It is dropped.

## The trace can be checked against an outside witness

`scripts/gate-study/trace-witness.ts` runs the scripted model through the REST path on all 52 seeded
cases, records every HTTP request the agent's Salesforce client makes, and compares them with the
practice server's own request log. Result: 710 requests on each side, none missing on either side, same
order. So a trace that records requests at that point can be proved complete.

## What this changes in the plan

- The decision rule becomes the sequential rule above.
- With 8 points as the harm line, the golden set stays at 200 cases. With 5 points it must grow to about
  300, which needs about 90 more labelled cases than exist today once a separate truth pool is kept.
- The usage estimate in the plan was too low. It priced the gate's own runs but not the truth pool each
  test change also needs, and it underestimated tokens per case (production CasePilot uses about 78,000
  tokens per case; the plan's Haiku setup is expected near 40,000). The corrected estimate is in
  `docs/release-gate/protocol.md`.

## Limits of this study

- The noise model is a simplification: cases are independent and measures are independent. The pilot
  (40 cases run several times) measures the real flip rate and whether measures move together.
- November's flips came from Sonnet releases. Haiku may be noisier. The pilot checks that too.
- A simulation shows the rule works when the noise looks like the model. Test 2 in the protocol checks
  it on real changes.
