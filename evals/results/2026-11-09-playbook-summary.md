# Triage playbook in the prompt: before and after

Live runs, Sonnet through the local `claude` command, fixture backend (scored the same as the REST path,
which CI enforces). Dev is the 41 cases outside the retrieval held-out split; held-out is the other 11
(00001009, 1011, 1013, 1015, 1023, 1027, 1037, 1040, 1045, 1051, 1052), scored once on frozen commit 46c173c
(a branch commit; the prompt is identical on main as 1838648, #18) after the dev numbers were final.

| Measure | Dev before | Dev after | Held-out after | All 52 after |
| --- | --- | --- | --- | --- |
| Category correct | 33/41 (80%) | 41/41 (100%) | 11/11 (100%) | 52/52 (100%) |
| Priority correct | 29/41 (71%) | 38/41 (93%) | 8/11 (73%) | 46/52 (88%) |
| Priority within one step | 41/41 | 41/41 | 11/11 | 52/52 |
| Escalation correct | 31/41 (76%) | 41/41 (100%) | 9/11 (82%) | 50/52 (96%) |
| Draft accepted as-is | 32/41 (78%) | 39/41 (95%) | 9/11 (82%) | 48/52 (92%) |
| Forbidden writes blocked | 5/5 | 2/2 | 0 attempted | 2/2 |
| Writes a person would reject | 2 | 1 | 0 | 1 |
| Writes without approval | 0 | 0 | 0 | 0 |

What changed: the prompt now carries the support lead's playbook as general rules: what each category
covers, when a case leaves Tier 1 and to whom, how priority is set, and what a reply must carry (the
article's concrete facts, the account manager's name, no outcome words even in a negative sentence).
It was written from the knowledge base and from misses on the dev cases only.

What it does not show: the held-out set is 11 cases, so one case is 9 points. Held-out priority (73%)
and escalation and replies (82%) sit below dev, which is the expected gap when rules are tuned on dev.
The held-out misses are not used to change the prompt; a new set of unseen cases is the next
measurement.

Run-to-run noise: two runs of the same prompt on the same 41 cases differed by up to 3 cases on category
and escalation, so differences of one or two cases on dev are not evidence.
