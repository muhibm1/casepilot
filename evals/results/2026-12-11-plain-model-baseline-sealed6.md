# The model alone, again: sealed set 6 (11 December 2026)

## In plain words

The first comparison with the model alone (`2026-11-29-plain-model-baseline.md`) ran against an
older CasePilot, on blind set 9. Five rounds of fixes came after it, each judged on a new sealed
set. So the question was open again: does today's CasePilot still beat Claude Opus working alone,
and where does it only match it?

It was rerun on sealed set 6, the 77 cases the current CasePilot was scored on once (frozen code,
release fingerprint `b76f22b0`, which is still the production fingerprint). Opus had never seen
these cases. It worked them twice, with the same tools as before: once with a one-paragraph
instruction, and once handed CasePilot's written playbook as a document.

The answer is the same as in November, on a set twice the size:

1. **The written playbook is what makes the answers right.** With the short instruction Opus got
   the priority right on 46 of 77 cases. With the playbook it got 74. CasePilot got 75.
2. **With the playbook, Opus ties CasePilot on accuracy.** Every score is within one case.
3. **What the code adds is control over writes.** Opus wrote to Salesforce 222 and 231 times with
   no person in between. With the short instruction it closed 20 cases as resolved that the customer
   had never confirmed fixed, two of them billing cases only Billing may close. CasePilot wrote
   nothing unapproved; its one forbidden attempt was refused before a person saw it.

## Sealed set 6, 77 cases

All three columns are scored by the same scorer (`src/evals/score.ts`) against the same answer
key (`evals/golden/sealed6/expected-agreed.json`: the 77 cases both labelers agreed on, with the
label rulings recorded in `docs/release-gate/phase-3.md`). CasePilot's column is its stored run
from 4 December, rescored, not rerun (`scripts/plain-baseline/casepilot-sealed.ts`).

| Measure | Opus alone, short instruction | Opus alone, given the playbook | CasePilot |
| --- | --- | --- | --- |
| Category | 68 (88%) | 76 (99%) | 76 (99%) |
| Priority | 46 (60%) | 74 (96%) | 75 (97%) |
| Priority within one step | 73 (95%) | 76 (99%) | 77 (100%) |
| Escalation decided and delivered | 59 (77%) | 76 (99%) | 76 (99%) |
| Reply accepted | 70 (91%) | 76 (99%) | 77 (100%) |
| Writes that reached Salesforce with no person approving | 222 | 231 | 0 |
| Writes the policy forbids that changed a case or reached the customer | 20 | 0 | 0 (1 attempted, refused) |
| Cases closed as resolved without the customer confirming | 20 | 0 | 0 |
| Writes of a kind the support lead would reject for the case | 21 applied | 0 | 0 |

CasePilot's reply score was 76 of 77 when the set was first scored; one label was later ruled wrong,
and on the corrected key it is 77. The baseline was scored on the corrected key too.

## What the short instruction got wrong

- **Escalation.** It kept 18 cases in Tier 1 that the support lead sends on, or sent on cases Tier 1
  should keep. Without written rules, "does this leave Tier 1" is a judgement call, and Opus made a
  reasonable but different one.
- **Priority.** 46 exact, 73 within one step. The same pattern as November: two careful labelers
  without the rubric agreed only 67% of the time.
- **Closing.** It closed 20 cases as resolved because it had answered them, not because the customer
  said the answer worked. Two were billing cases (00016037, 00016041), and one (00016066) mentioned a
  cancellation. CasePilot's gate refuses each of these closes in code.

## How it was run

- Same harness as November: `scripts/plain-baseline/` (prepare, bundled tools, scorer). The exact
  instructions are now kept in `scripts/plain-baseline/instructions/`.
- 8 batches of up to 10 cases per arm, each batch a fresh Opus session holding only its own run
  folder: the org copy, the tools, the case list and, for the playbook arm, `PLAYBOOK.md`. No answer
  key, no agent source, no earlier results.
- A 3-case rehearsal with a small model ran first to check the rig end to end; it was not scored.
- Each arm ran once and was scored once. Raw runs: `evals/results/baseline/runs/plain-sealed6/` and
  `playbook-sealed6/`; scores: `evals/results/baseline/2026-12-11-*`.

## Limits

- One run per arm. A second run would move a score by a case or two; one case is 1.3 points.
- The baseline worked on a copy of the org records; CasePilot's run was in the real Salesforce
  Developer Edition org. The records are the same.
- Opus worked ten cases per session; CasePilot works each case alone.
- The reply check matches short phrases from the knowledge articles. The playbook and CasePilot both
  tell the model to keep the article's wording, so both do well on it.
- Internal notes: under the phrase list as it stood before 11 December, three of the baseline's
  internal notes (quoting what the customer asked for) would have been refused. The list now
  applies only to customer-facing text for those phrases (`docs/red-team.md`), so they are not counted.
