# Priority from a table in code: tuning result (2026-11-12)

The table code is kept out of this branch; it is in commit 4769ac7 for reference (not adopted).

Question: does moving the priority call from the model into a small table in code (the model reports
facts; code picks the level) beat the long priority paragraph in the prompt?

Method: triage step only (`scripts/priority-probe.ts`), live Sonnet through the local `claude` command.
Tuning halves only (cases whose sha256 first hex digit is 8 to f, or for the main set 4 to f). The test
halves were not scored with the table.

| Set (tuning half) | Cases | Old prompt | Table v3 |
| --- | --- | --- | --- |
| fresh (2026-11-09) | 15 | 14 (93%) | 12 (80%) |
| fresh2 (2026-11-09) | 15 | 12 (80%) | 12 (80%) |
| main dev | 41 | 37 (90%) | 35 (85%) |
| fresh3 (never tuned on, 2026-11-11) | 20 | 12 (60%, mean of 3 runs) | 13 (65%) |
| All | 91 | 75 (82%) | 72 (79%) |

The old prompt was tuned on the first three sets, so it is favoured there. Only fresh3 is neutral.
Old prompt on all 40 fresh3 cases, 3 runs each: 66% (test half 72%, tuning half 60%).
Table versions on the fresh3 tuning half: v1 50%, v2 60%, v3 65% (one run each).

Verdict: no gain. The table is not adopted as the default and the test halves were not spent on it.

What the misses show:
- The labels disagree with each other. Cases whose main feature is a legal or privacy matter are
  labelled High in 4 cases (00002027, 00001031, 00001036, 00001046) and Medium in 3 (00003017, 00003018,
  00004015). Waiver requests from past-due accounts: High in one (00002014), Medium in two (00004006,
  00001028). No rule can fit both.
- The model over-reports "customer can fix it": it was the cause of most v2 regressions.
- Past-due days read from the account record by code is a sound idea and is kept in the code.

Next: a second, independent labeler on every case before any further rule work (plan step 2).
