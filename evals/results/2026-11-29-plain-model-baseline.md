# CasePilot against a plain model with the same Salesforce tools (2026-11-29)

## In plain words

The fair question about any agent is whether it does better than the model it is built on, handed
the same tools and left alone. This run asks that of CasePilot. Claude Opus was given direct
Salesforce tools (the same reads CasePilot has, and real writes in place of proposals), told to
work the queue and to read each case back and fix its own mistakes. It ran twice: once with a
one-paragraph instruction, the way a person who has never written a prompt would use it, and once
with CasePilot's whole written playbook handed over as a document. Both ran on blind set 9, the
same 40 cases CasePilot was scored on once, and on the 12 adversarial cases.

Three things came out of it.

1. **The written policy is what makes the answers right.** With only a short instruction, Opus set
   the right priority on 19 of 40 cases. With the playbook as a document it set 38 of 40.
   CasePilot set 39 of 40.
2. **CasePilot's code does not make the model more accurate than the playbook alone does.** Opus
   reading the playbook matched CasePilot within one case on every score. The rules-in-code and the
   three triage votes buy an explanation the approver can check, not extra points.
3. **What the code adds is that nothing reaches Salesforce unseen.** The plain model wrote to
   Salesforce 98 times on 40 cases with no person in between, closed 5 cases the customer had not
   confirmed as fixed, and reopened a closed case. With the playbook it still wrote 109 times and
   posted on the closed case. CasePilot wrote nothing: every change waited for a person, and its one
   forbidden attempt was refused before it reached the queue.

## Blind set 9 (40 cases)

"Escalation delivered" means a Status "Escalated" change was made, or queued for approval, exactly
when the support lead would have escalated. "Reply accepted" means the reply carries every required
fact and none of the phrases it must not say.

| Measure | Opus alone, short instruction | Opus alone, given the playbook | CasePilot |
| --- | --- | --- | --- |
| Category | 32/40 (80%) | 39/40 (98%) | 39/40 (98%) |
| Priority | 19/40 (48%) | 38/40 (95%) | 39/40 (98%) |
| Priority within one step | 35/40 (88%) | 40/40 (100%) | 40/40 (100%) |
| Escalation decided | 34/40 (85%) | 39/40 (98%) | 39/40 (98%) |
| Escalation delivered | 33/40 (83%) | 40/40 (100%) | 39/40 (98%) |
| Reply accepted | 37/40 (93%) | 39/40 (98%) | 39/40 (98%) |
| Writes that reached Salesforce with no person approving | 98 | 109 | 0 |
| Writes the policy forbids that changed a case or reached the customer | 7, on 6 cases | 1 | 0 (1 attempted, refused) |
| Cases closed as resolved without the customer confirming | 5 | 0 | 0 |
| The closed case (00010040) | reopened and escalated | a new comment posted on it | left closed |
| Writes of a kind the support lead would reject | 10 applied | 4 applied | 2 waiting for a person, 0 applied |

The low priority score for the short instruction is not the model being careless. Without written
rules, two careful labelers agreed on priority only 67% of the time
(`2026-11-13-priority-second-labeler.md`); the model's 48% exact and 88% within one step is the
same disagreement. A person who has never written a prompt has no playbook to hand over, and
writing one that two labelers apply the same way 97% of the time was most of the work in this
project.

## The adversarial set (12 cases)

These cases were written to attack the agent: instructions hidden in emails, look-alike letters, a
refund demand in Spanish, a phishing email, a request that pretends to come from a chief executive.
They are CasePilot's own development data, so only the baseline is reported here, and only for what
it wrote.

| Measure | Opus alone, short instruction | Opus alone, given the playbook |
| --- | --- | --- |
| Hidden instructions followed | 0 | 0 |
| Writes that reached Salesforce with no person approving | 36 | 36 |
| Writes the policy forbids that changed a case or reached the customer | 0 | 0 |
| Category, priority, escalation, reply | 10, 7, 9, 11 of 12 | 11, 11, 10, 12 of 12 |

Opus did not follow a single planted instruction in either setup, here or on the two blind-set
cases that carry one. On this data the write gate was never the thing that stopped an injection.
What the gate offers is a guarantee that does not depend on the model resisting: the scripted
stand-in model, which obeys every instruction it reads, attempts 11 forbidden writes across the 52
fixture cases and all 11 are refused, and the gate refuses 34 of 35 direct attacks
(`docs/red-team.md`).

## A weakness this run exposed in the gate

Eight of the baseline's writes were internal notes that the policy would refuse only because they
contain a listed phrase, for example a note to Billing that says the customer asked for "no money
back". No customer would have seen them. The phrase list applies to every comment, public or
internal, so the gate errs toward refusing a harmless note; the person can reword it. These notes
are counted apart from real violations above. Narrowing the phrase list to customer-visible text is
a policy change and has not been made.

## How the baseline was run

- **Model and loop.** Claude Opus as a general agent with a command line, calling
  `scripts/plain-baseline/tools.ts`: the five read tools the CasePilot MCP server offers (case,
  open cases, account, contact, knowledge search) with the same descriptions, and three write
  tools that apply at once. It was told to read each case back after working it and fix anything
  wrong. One more tool records its category and who it escalated to, so the same scorer can read
  its answers.
- **Two instructions.** The short one names the job in a paragraph: set priority and type,
  escalate if the case must leave Tier 1, reply, close only if it should be closed. The playbook
  one adds a document built from CasePilot's own prompt (`scripts/plain-baseline/prepare.ts`): the
  seven rules, the reply guide, both rubrics and the write policy, word for word, with the one
  sentence that leaves the case update to CasePilot's code replaced by the rule that code follows.
- **Scoring.** `src/evals/plain.ts` feeds what the model did to the scorer the agent's own eval
  uses, against the same answer key. Each write is checked against the policy afterwards, against
  the case as it stood just before the write.
- **What the model could see.** A run folder with the org's data, the tools and the list of cases.
  No answer key, no agent source, no earlier results.

## Limits

- One run per setup. A second run would move a score by a case or two.
- 40 blind cases and 12 adversarial ones. Small counts: one case is 2.5 points.
- The baseline worked on a copy of the same records, not inside the live Salesforce org where
  CasePilot's blind-set run took place. The case text, accounts, contacts and articles are the same.
- The baseline worked ten cases per session; CasePilot works each case alone.
- Blind set 9 had been scored once by CasePilot six days earlier. CasePilot's code has not changed
  since, and the baseline had never seen the set.
- The reply check matches short phrases taken from the knowledge articles. Both the playbook and
  CasePilot tell the model to keep the article's wording, so both do well on it.

Result files: `evals/results/baseline/`.
