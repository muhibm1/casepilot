# Priority labels: a second, independent labeler (2026-11-13)

A separate model, given only the case text, the account and contact files and a plain
definition of Critical, High, Medium and Low (no prompt, no code, no existing labels),
labelled all 152 cases (52 fixtures, fresh, fresh2, fresh3). 27 labels carry low confidence.
Labels: evals/relabel/priority-labels-blind.json.

## The two labelers agree on 102 of 152 (67%)

Without the 27 low-confidence labels: 89 of 125 (71%). Where they differ: existing Low vs new
Medium 23, existing Medium vs new High 13, existing High vs new Medium 6, other 8. So the
exact-match ceiling for priority on this label set is about two thirds to 70%.

## The agent against each labeler (frozen runs, no new model calls)

| set | cases | existing labels | blind labels |
| --- | --- | --- | --- |
| fixtures held-out | 11 | 10 (91%) | 8 (73%) |
| fixtures dev (tuned on) | 41 | 38 (93%) | 28 (68%) |
| fresh test | 15 | 13 (87%) | 12 (80%) |
| fresh tuning | 15 | 12 (80%) | 10 (67%) |
| fresh2 test | 15 | 12 (80%) | 12 (80%) |
| fresh2 tuning | 15 | 11 (73%) | 12 (80%) |
| fresh3 old prompt, 3 runs, all 40 | 120 | 79 (66%) | 76 (63%) |

The agent matches either labeler about as well as the two labelers match each other. The high
dev score against the existing labels (93%) is partly fitted: against the independent labels
the same 41 cases score 68%. Priority is at the label-noise ceiling, not an agent weakness.
