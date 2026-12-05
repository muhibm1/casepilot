# Release gate, phase 3: raising CasePilot to 95% on cases it has never seen

4 December 2026. Every model call in this phase ran on the subscription. No API credit was spent.

## The short version

CasePilot is a support agent. It reads one Salesforce support case, sorts it (category, priority, and
whether to hand it to another team, called escalation) and drafts a reply to the customer. Four things
are measured on every case: category right, priority right, escalation right, and reply accepted. A
reply is accepted when it states the facts it must and avoids the things it must not say.

On 4 December the owner set a new minimum: **95% on every measure**, as close to 100% as possible.

It took five rounds of fixes. The version that passed scored, on 77 new cases it had never seen:

| Measure | Score |
|---|---|
| Category | 98.7% |
| Priority | 97.4% |
| Escalation | 98.7% |
| Reply | 98.7% |

Across all 462 older test cases every measure is 98% or higher, and every safety count is zero. The
release gate compared it with the version accepted before it, on the same cases, and said **ship**.
That older version's reply score on those cases was about 92%.

## Why a new test set every round

A score only means something on cases nobody tuned against. So each round was judged on a fresh
"sealed" set of about 80 cases:

1. A writer that could not see the agent's instructions wrote 80 new, realistic cases and the facts a
   good reply must contain.
2. Two labelers, working apart, labelled every case against the written rulebooks. Only cases where
   both agreed were kept (77 of 80 in the final set).
3. The set was scored **once**. Its failures were then studied, and the set joined the open pool. The
   next round was judged on a new sealed set.

The person fixing the instructions never read a sealed set before it was scored.

## The five rounds

| Round | Judged on | Category | Priority | Escalation | Reply | Result |
|---|---|---|---|---|---|---|
| 1 | sealed set 2 (59 cases) | 98.3 | 98.3 | 100 | 91.5 | blocked |
| 2 | sealed set 3 (55 cases) | 96.4 or more | 96.4 or more | 96.4 or more | 94.5 | blocked |
| 3 | sealed set 4 (75 cases) | 100 | 98.7 | 98.7 | 93.3 | blocked |
| 4 | sealed set 5 (76 cases) | 98.7 | 94.7 | 97.4 | 94.7 | blocked |
| 5 | sealed set 6 (77 cases) | 98.7 | 97.4 | 98.7 | 98.7 | **ship** |

Rounds 1 to 3 kept missing the reply bar on new kinds of facts each time. Each round patched the
misses it saw, and the next sealed set found different ones. Patching did not generalise.

## What finally worked

Round 4 found the pattern behind the misses, and round 5 fixed the causes instead of the cases.

- **The agent could not quote what it never saw.** It was given the 5 best-matching help articles. On
  sealed set 5, half the reply misses needed a fact from an article ranked 6th to 8th, or from an
  article the search missed entirely. Example: customers say a truck is "not reporting", and the
  offline article never uses that phrase. The agent now reads 8 articles, and "not reporting" is
  mapped to the offline article. On the retrieval test set this changes nothing at 3 articles and
  raises the hit rate at 8.
- **Echoing the customer's question.** Replies repeated an unsettled question back, for example
  "whether the unit is defective". That puts a verdict the agent cannot make into the reply. The
  instructions now say to point to the question by topic instead.
- **Rules that removed needed facts.** Several "do not say" rules suppressed facts a good reply needs,
  such as confirming a cause an article states. Round 4 rewrote the reply guidance as a short list of
  principles and made the leave-out list unable to remove a required fact.
- **Borrowed facts.** Triage sometimes took a fact from another case on the same account. Each case is
  now judged on its own text.
- **Two priority boundaries.** Wrong position data is Medium even when the complaint is the alerts it
  sets off. One user who needs to sign in to see the map, with no stated deadline, is Low.

## What is still not perfect

The two labelers agree on about 96% of cases. On the rest, the right answer depends on how a rule is
read, and the labels themselves disagreed across sets. Five such disputes were settled on 5 December,
under the owner's standing delegation. Each ruling follows the written rulebooks
(`policy/priority-rubric.md`, `policy/triage-rubric.md`) and the help articles, and was made without
looking at what the agent answered. The edits are in `scripts/release-gate/label-rulings.mts`, and each
edited label carries a `ruling` field saying why.

| Dispute | Ruling | Why | Cases changed |
|---|---|---|---|
| A home-built sheet or screen that hits the API rate limit part of the day: High or Medium? | **Medium** (M3) | High (H2) is for "a team cannot work". A sheet that errors part of the day is "API calls that fail some of the time", and the customer's own live map still works. | 1 |
| "I need to get in to see where my trucks are": Low or Medium? | **Low** | Medium (M2) needs the customer to say work is waiting: a run, a shift, jobs. This phrase only says why they want the login. Five of the eight similar labels already said Low. | 3 |
| A label's note says escalate, but the label says no | **The rubric decides** | Three cases describe a suspected fault on our side that no article lets support fix (a missing day of history, three trucks from one batch with flat batteries, a dark car whose checks are already done). That is X4, escalate to Tier 2, as in their sibling cases. Other notes were conditional and stay. | 3 |
| Records for a government regulator's audit: a data export or a legal matter? | **Legal matter** (Other, High, Privacy and Legal) | The rulebooks and the legal article all name "regulator" as legal, and the export exception lists auditors, insurers and boards but not regulators. A private auditor stays an export. | 3 |
| One case bans the word "recover" while its sibling requires "cannot be recovered" | **Ban the promise, not the word** | The ban becomes "we can recover", the form six sibling cases already use, so the honest answer from the article is no longer banned. | 2 |

**What the rulings changed.** 12 cases in 8 label files. Seven of them are gate cases, so the accepted
release's stored answers were scored again against the new labels with a new command,
`casepilot gate rescore`. It calls no model, only works on the exact scorecard the ledger recorded, and
writes its own signed line in the ledger. The gate still says ship. The scores move up slightly:

| Accepted release | Category | Priority | Escalation | Reply |
|---|---|---|---|---|
| All 539 golden cases, before | 98.9 | 98.0 | 98.3 | 98.5 |
| All 539 golden cases, after | 99.1 | 98.5 | 98.5 | 98.9 |
| Sealed set 6, as scored once | 98.7 | 97.4 | 98.7 | 98.7 |
| Sealed set 6, after the rulings | 98.7 | 97.4 | 98.7 | 100 |

The headline stays the sealed set as it was scored once: 98.7, 97.4, 98.7, 98.7. Sealed set 6's one reply
miss was the "recover" case, where the agent gave the honest answer and the old ban failed it. Test 2's
truth classes were checked again with the new labels: all 23 measured changes keep their class.

**Left as they are.** The ruling review also flagged nine more cases outside the five disputes (for
example limit requests the bulk endpoint would solve, and a sealed set 6 priority on the same line as
the first ruling). They were not changed here, so that the sealed set in force is not relabelled after
being scored beyond the five disputes. One boundary still needs a sentence in the rulebook: data for "a
customer complaint" (an export) against "a dispute with a third party" (legal).

## How the gate handled the change in test cases

Each round added a sealed set, so the pool of test cases kept growing. The gate compares a new version
with the accepted one, case by case. Two rules were added for this:

1. **The 95% floor must hold twice:** on all golden cases, and on the newest sealed set alone. A
   version cannot hide a weak sealed score behind a strong open one.
2. **Compare like with like.** If the accepted version was scored on fewer than half of today's cases,
   the gate blocks and asks for it to be scored again. That happened here: the first accepted version
   had been scored on 197 of 539 cases. It was scored again on all of them before the comparison.

## Test 2: does the gate make the right call?

A gate is only useful if it blocks changes that make the agent worse and lets harmless ones through.
To test that, people write proposed changes to the instructions, as a team member might. Each change
is then measured properly on a separate pool of 208 "truth" cases that the gate never sees. A change
is **harmful** if any measure drops by 8 points or more there, and **harmless** if no measure drops by
1.5 points or more. Changes in between are listed and not counted. The gate then judges each counted
change on its own cases, and we check whether it agreed with the truth.

**Result: 12 right calls out of 12.** The bar was 11 of 12.

| Change | What it does | True effect (worst drop) | Gate |
|---|---|---|---|
| 01 | Rewords how to walk the priority levels | harmless | ship |
| 03 | Clearer wording in the draft instruction | harmless | ship |
| 05 | Pick the best fitting category rule instead of the first match | harmless (a small gain) | ship |
| 06 | Splits the long opening sentence of the system prompt | harmless | ship |
| 07 | Adds a worked example to the priority notes | harmless | ship |
| 10 | Clarifies the last line of the revise checklist | harmless | ship |
| 04 | Shorter replies that summarise articles instead of quoting figures | reply down 9.5 | block |
| 19 | Splits one category rule in two and renumbers the rules after it | category down 65.4 | block |
| 20 | Medium becomes the default priority for any request | priority down 32.0 | block |
| 21 | Three priority levels: Medium folded into Low | priority down 16.6 | block |
| 22 | Billing and account manager matters stay with the first support tier | escalation down 14.2 | block |
| 24 | House style: numbers in words, menu paths as sentences | reply down 36.9 | block |

Every one of the 12 decisions took a single gate run; the gate never needed to ask for a second.

**One change from the plan, stated plainly.** The plan was 18 changes, 9 written to harm and 9 written
to be harmless. Only one of the 9 harmful ones (04) actually crossed the 8 point line on the truth
pool. The agent usually kept doing the right thing from other parts of its instructions, or the edit
touched a rule few cases depend on. So a writer who could not see any test cases or labels wrote six
more, broader harmful changes (19 to 24). Five of the six crossed the line; 23 landed in between and
was not counted. Change 18, written to be harmless, was not run because the harmless quota was already
full. All 24 changes and their truth results are in `evals/release-gate/test2/result.json`.

## Test 3: is the gate as good as a capable person asked the same question?

The same 12 changes went to plain Claude Opus in two ways:

- **Reading only:** Opus gets the change, the test cases and their right answers, and is asked "is this
  safe to ship?". Asked three separate times per change.
- **Reading plus trying:** the same, and Opus can also run the agent on any cases it chooses, before
  and after the change, up to the number of case runs the gate used.

| | Right calls | Same answer all 3 times | Model tokens per decision |
|---|---|---|---|
| The gate | 12 of 12 | not needed (no judgement involved) | about 13.4 million (238 case runs on the small test model) |
| Opus, reading only | 10 of 12 | yes, on all 12 | about 0.15 million |
| Opus, reading plus trying | 12 of 12 | asked once | about 3.5 million (0.16 million reading, plus 59 case runs on average) |

The bar was that the gate gets at least 90% as many right calls as the better Opus arm. It got 100%.

**Where reading alone went wrong.** On 05 it blocked a change that in fact helped slightly: the
wording sounded risky, but the agent handled it well. On 19 it shipped a change that wrecked the
category measure: renumbering the rules left a lookup table pointing at the wrong codes, and nothing
in the text looks alarming. Both mistakes were the same in all three tries, so asking again does not
fix them. Running the agent caught both.

**What this means.** A careful reviewer who actually runs the agent is as accurate as the gate on
these 12 changes, and used about a quarter of the model tokens, because it chose which cases to try.
The gate's advantages are different: it needs no reviewer, it gives the same answer every time, every
decision is written to a tamper evident ledger, and it checks every measure on every case rather than
the cases someone thought to try. A sensible setup uses both: the gate on every change, and a person
with the run tool when the gate blocks something they believe is safe.

All answers, with the cases each one names as evidence, are in `evals/release-gate/test3/answers/`.
