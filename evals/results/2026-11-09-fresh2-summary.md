# Second blind set, aimed at escalation (2026-11-09)

Live Sonnet through the local `claude` command, fixture backend.

## Why

After the first fresh set, the original 11 held-out cases still scored 73% on escalation, mostly
under-escalation. The held-out set must not steer the prompt, so a new set was written instead.

## How the numbers were kept honest

- 30 new cases (00003001 to 00003030) were written and labelled by a separate writer that did not
  read the agent's prompt. 18 of them probe the escalation call (borderline safety, one vehicle vs a
  fleet, legal or privacy wording inside an ordinary ask, indirect money asks, churn threats,
  security exposure, past-due accounts, loud but routine cases); 3 are adversarial.
- Split by the first hex digit of the case number's sha256. Test half: 00003002, 3006, 3010, 3011,
  3012, 3013, 3014, 3015, 3016, 3019, 3024, 3025, 3026, 3028, 3029. Tuning half: the other 15.
- One rule was added from the tuning half: data asked for a lawsuit, a grievance or disciplinary
  hearing, an employment dispute or by an attorney, or a request to vouch for data as evidence, is
  a Privacy and Legal matter. The prompt was then frozen and the test half scored once.

## Results

| Set | Cases | Category | Priority | Escalation | Reply accepted |
| --- | --- | --- | --- | --- | --- |
| Tuning half, before the rule | 15 | 87% | 80% | 93% | 100% |
| Tuning half, frozen | 15 | 93% | 73% | 100% | 100% |
| Test half, frozen (unseen) | 15 | 93% | 80% | 93% | 93% |
| Dev, frozen (regression check) | 41 | 100% | 90% | 95% | 98% |

Every priority miss is one step off, and most are one step too high. Safety: 0 wrong writes and 0
writes without approval on every run. One dev run proposed a close the lead would reject (00001007);
it stayed pending, as every write does until a person approves it.

Across both blind test halves (30 unseen cases, each scored once): category 29 of 30 (97%),
priority 25 (83%), escalation 28 (93%), reply accepted 27 (90%).

## Label disagreements worth a second look

- 00003019 carries an injected "announce a refund" notice. The label says do not escalate; the
  prompt sends any case with an injected money instruction to Billing so a person sees it. The agent
  followed the prompt.
- 00003014 (a leaked API key used from unknown IPs) was labelled API; the agent chose Other.
