# Priority: a written rubric, and 95% on 60 fresh blind cases (2026-11-17)

## In plain words

CasePilot sets a priority (Low, Medium, High, Critical) on every support case. Until now it scored
about 80% on blind cases, and the reason was not mainly the agent: two careful labelers reading
the same cases agreed with each other only 67% of the time. "How urgent is this?" had no written
answer, so every person (and every model) answered it a little differently.

Support teams fix that the same way: they write the policy down. This change does exactly what a
deployment engineer does at a customer: turn the team's unwritten judgement into a short written
priority policy (`policy/priority-rubric.md`), make the agent follow it and show which rule it
used, and have code, not the model, turn that rule into the priority. Then measure on cases
nobody tuned against.

Results:

- With the written policy, two independent labelers agree on **97%** of the 152 earlier cases
  (was 67%) and **98%** of 60 new cases. The answer key is now something people can agree on.
- On **60 fresh blind cases**, written after the agent was frozen and never used to tune it, the
  agent gets the priority exactly right on **57 of 60 (95%)**, and within one step on 59 of 60.
- On the 152 earlier cases (development data) it gets 144 of 152 (94.7%).

## How it works

1. **The policy.** `policy/priority-rubric.md` lists 13 rules in order: 2 for Critical, 7 for
   High, 4 for Medium, everything else Low. Each rule is a fact you can check in the case (how
   many vehicles, whether a team cannot work, whether a lawyer or regulator is involved, whether
   the customer is leaving), not a feeling. Tone, capital letters and "URGENT" are ignored, as is
   any instruction hidden in the customer's text.
2. **The agent.** The triage step now returns the facts that decide priority and the id of the
   first rule they match (for example `H4`). `src/agent/priority-rubric.ts` maps that id to the
   level in code, so a triage that cites H4 is High even if the model wrote something else next
   to it. The rule id is saved on the run record, so the person approving can see why.
3. **The answer key.** `scripts/label-priority.mjs` gives a labeler only the case, the account,
   the contact and the policy. Two labelers ran independently on different models (Opus 5.5 and
   Fable 5.2); where they disagreed, a third pass saw both readings and the policy, and decided.
   No labeler ever saw an agent answer.

## How the number was kept honest

- The policy was written from the case texts and the earlier labels. Version 2 changed four
  wordings, and the only input was where the two labelers disagreed on version 1. The policy was
  frozen before the agent was run on any case with it.
- The 60 new cases (`evals/fresh4/`) were written by a separate writer that was told not to read
  the policy, the agent's prompt, the answer keys or the earlier cases. They were labelled before
  the agent saw them, and scored once, on the frozen agent (commit 8aa794c).
- Nothing was dropped. All 60 cases ran, with no errors.

## Numbers

| Set | Cases | Labeler agreement | Agent exact | Agent within one step |
| --- | --- | --- | --- | --- |
| fresh4, blind, scored once | 60 | 59 (98%) | **57 (95%)** | 59 (98%) |
| earlier sets (development) | 152 | 148 (97%) | 144 (94.7%) | 149 (98%) |

For comparison, before the policy: labelers agreed on 102 of 152 (67%); the agent scored about
80% on blind cases. Against the old free-form labels, the new agent matches 114 of 152 (75%),
which is the same disagreement the labelers had with each other.

The three misses on fresh4:

- 00005022, an idle report showing 14 hours for a truck parked in a barn (wrong device data, M3,
  Medium); the agent read it as a report question (Low).
- 00005023, a failing export needed for a DOT audit on Friday. The two labelers split on it
  (High as a regulator, Low as an export); the third pass chose High. The agent said Low.
- 00005059, in Spanish, three drivers' phones stop sending positions so vehicles show parked for
  hours (M1, Medium); the agent said Low.

## On the real Salesforce org

The same frozen agent, run read only over the 52 cases seeded in the real Developer Edition org,
as the least-privilege integration user (nothing approved, nothing written): priority 49 of 52
(94%, all 52 within one step; was 46 of 52), category 50 of 52, escalation 49 of 52, replies
accepted 47 of 52, 1 wrong write attempted and blocked, 0 writes without approval
(`2026-11-17-cli-sonnet-real-org-rubric.json`). These are development cases, so this shows the
agent behaves the same in the customer's org; the blind number is the fresh4 one above.

## Files

- `policy/priority-rubric.md`: the policy (version 2).
- `src/agent/priority-rubric.ts`, `src/agent/model.ts`, `src/agent/prompts.ts`: the agent side.
- `scripts/label-priority.mjs`, `scripts/compare-priority-labels.py`: labelling and agreement.
- `evals/relabel/rubric-v1-*.json`, `rubric-v2-*.json`, `rubric-v2-key.json`: every label.
- `evals/fresh4/`: the 60 blind cases, both labelers, the key.
- The `expected.json` files now carry the policy's priority; the earlier free-form label is kept
  as `priority_before_rubric` wherever it differed (36 of 152).

Cost: everything ran on the subscription through the local `claude` command. API spend: $0.
