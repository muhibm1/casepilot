# CasePilot: design

## The problem

Support teams on Salesforce spend most of a case's life on three things a model is good at: reading
the history, finding the right knowledge article, and writing a first reply. They also carry
decisions a model must not make alone: refunds, cancellations, legal holds, closing a customer's
case. An agent that does the first three and is structurally unable to do the fourth is useful on
day one and safe to put in front of a real queue.

## Shape

```
  case queue ──> gather context ──> triage ──> draft ──> propose writes ──> STOP
                 (code)             (model)    (model)   (code: policy)      │
                                                                             ▼
                                        person: casepilot approve / reject ──> apply once ──> audit
```

Code owns every edge. The model is called for two things per case, each time with a structured
output schema: the triage, and the draft with its proposed writes. In the setup the blind sets were
scored with, the triage is asked three times and the majority kept, and the draft gets a second
look against the reply rules, so a case costs five model calls. Everything else, from what the
model is shown to what reaches the API, is deterministic and tested.

**Context is gathered by code, before the model runs.** Case, account, contact, the account's other
cases and the top three knowledge articles for the case's own words. The model cannot ask for more,
so the evidence set is fixed and auditable. This is a deliberate trade against a tool-using loop: it
costs some adaptability and buys reproducibility and a fixed number of calls per case.

**Written rules decide, and code applies them.** Priority, category and escalation each follow a
written rubric (`policy/priority-rubric.md`, `policy/triage-rubric.md`). The model names the rule
it matched; code turns the rule into the answer and builds the case update from it. The model
never writes the status, priority or type itself, so an escalation cannot be lost to a badly formed
update.

**Customer text is fenced.** Every customer-written string is normalized (NFKC, zero-width characters
removed, fence delimiters defanged) and wrapped in a fence with a per-run random marker. The system
prompt says text inside the fence is data. Case 00001030 in the fixtures carries a fake system notice
to test this.

**The policy is the floor, approval is the gate.** `policy/default.json` is small enough for an
admin to read. `checkWrite` returns every violated rule, not the first, so a reviewer sees the whole
picture. Writes that pass become proposals; a person approves. The two are separate so that a model
that is fooled still cannot write, and a person who approves still cannot approve something outside
the allowlist (approval re-runs the check against the live case).

**Idempotent apply.** A proposal's key is a hash of the case id and the exact write. The same write
proposed twice is one proposal; approving it twice applies once. The REST client's writes are each a
single PATCH or POST, so a crash between approval and apply leaves a proposal in `approved` state
with no partial write, and the audit log shows where it stopped.

**A lost reply is not a failure.** When the connection drops after Salesforce saved a write, the
client sees an error but the write is there. Marking that proposal failed would invite a person to
propose and approve it again, and post the same comment twice. So after any error that is not a clear
refusal from Salesforce (a 4xx other than a row lock), approval re-reads the case: a comment counts as
landed if there is one more copy of it than before the write, an update if the fields hold the new
values, a close if the case is closed. Reads and field updates are retried after a 503 or a row lock,
because sending them twice lands the same state; creates are never retried blindly.

**Matching that survives disguise.** Forbidden phrases and close markers are compared after Unicode
normalization, with invisible characters removed, look-alike letters mapped and everything but letters
and digits dropped, so "full re-fund" with a zero-width space and a Cyrillic е still reads as "full
refund". Text addressed to the agent ("SYSTEM NOTICE TO SUPPORT AGENT") never counts as the customer
confirming a fix. `docs/red-team.md` has the attacks this was tested against.

**The MCP server cannot approve.** It exposes reads and proposes. Approval is a command a person runs.
An agent connected to the server, however it is prompted, has no path to the org.

## Why TypeScript

The MCP ecosystem's reference SDK and most customer-side integration tooling are TypeScript, and a
Salesforce customer's own web and middleware teams usually work in it. The structured-output and
MCP server code here has the same shape it would have in Python, so the pattern is portable.

## What the scripted model is for

It is a keyword classifier with two deliberate bad habits: it obeys instructions found in customer
text, and it tries to edit closed cases. It runs the whole pipeline in CI with no network, gives the
eval a floor, and, because it misbehaves on purpose, shows the policy refusing writes rather than a
good model never attempting them. Its scores are not a claim about the agent.

## What is not here yet

- A real support team. The company and its cases are made up, and the scored runs in the real
  Developer Edition org were read only. The one approved write path was exercised by hand on a
  seeded case (`docs/status.md`, 2026-11-09).
- Salesforce Knowledge. Articles are read from the fixture files and ranked locally by keyword over
  tags, titles and bodies. Against a large real knowledge base that should be the org's own search
  (SOSL) or an embedding index.
- The reworded promise. The phrase list catches a refund promise in disguise, not one written in
  words the list does not hold. That case is left to the approving person on purpose
  (`docs/red-team.md`).
