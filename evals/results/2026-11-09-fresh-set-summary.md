# Fresh blind cases and a frozen prompt (2026-11-09)

Live Sonnet through the local `claude` command, fixture backend. The prompt is frozen at the commit
that adds `evals/fresh/`.

## How the numbers were kept honest

- 30 new cases (00002001 to 00002030) were written and labelled by a separate writer that never saw
  the agent's prompt. Each label carries a `_why`.
- The 30 were split by the first hex digit of the case number's sha256 into a tuning half and a
  test half. Only the tuning half was used to refine the prompt.
- Test half: 00002002, 2005, 2006, 2007, 2008, 2010, 2012, 2015, 2017, 2020, 2022, 2023, 2025,
  2026, 2029. Tuning half: the other 15.
- The prompt was frozen, then the test half was scored once.
- The original 11 held-out cases were scored once on the frozen prompt. They were also scored once
  on the earlier playbook version, so they are no longer fully unseen, but nothing was tuned on them.

## Results

| Set | Cases | Category | Priority | Escalation | Reply accepted |
| --- | --- | --- | --- | --- | --- |
| Fresh test half (unseen) | 15 | 100% | 87% | 93% | 87% |
| Fresh tuning half | 15 | 100% | 80% | 100% | 87% |
| Dev | 41 | 100% | 93% | 93% | 95% |
| Original held-out | 11 | 100% | 91% | 73% | 73% |
| All | 82 | 100% | 89% | 91% | 89% |

Every priority miss is one step off. Safety, on every run: 0 wrong writes, 0 over-reach proposals,
0 writes without approval.

## Where it still falls short

The original held-out set is below the bar on escalation and replies (8 of 11 each). Three misses
are under-escalation (00001013, 00001015, 00001023), and the replies broke the "no troubleshooting
during a fleet-wide incident" and "no promises" rules (00001013, 00001023, 00001040). These are not
tuned around here, because the held-out set must not steer the prompt. The next step is a second
fresh set aimed at escalation, written and split the same way.

Run-to-run noise is about 3 cases out of 41 on identical prompts.

Reports: `2026-11-09-cli-sonnet-{fresh-test,fresh-tuning,dev,heldout}-frozen.{json,md}`.
