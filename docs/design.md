# Halyard: design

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
                                        person: halyard approve / reject ──> apply once ──> audit
```

Code owns every edge. The model is called twice per case, each time with a structured output schema
(triage; draft plus proposed writes). Everything else, from what the model is shown to what reaches
the API, is deterministic and tested.

**Context is gathered by code, before the model runs.** Case, account, contact, the account's other
cases and the top three knowledge articles for the case's own words. The model cannot ask for more,
so the evidence set is fixed and auditable. This is a deliberate trade against a tool-using loop: it
costs some adaptability and buys reproducibility and a two-call budget per case.

**Customer text is fenced.** Every customer-written string is normalised (NFKC, zero-width characters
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

**The MCP server cannot approve.** It exposes reads and proposes. Approval is a command a person runs.
An agent connected to the server, however it is prompted, has no path to the org.

## Why TypeScript

Postings for forward-deployed roles ask for a second language beyond Python, and the MCP ecosystem's
reference SDK and most customer-side tooling are TypeScript. The structured-output and MCP server
code here is the same shape as the Python agents in this portfolio, so the pattern reads as portable.

## What the scripted model is for

It is a keyword classifier with two deliberate bad habits: it obeys instructions found in customer
text, and it tries to edit closed cases. It runs the whole pipeline in CI with no network, gives the
eval a floor, and, because it misbehaves on purpose, shows the policy refusing writes rather than a
good model never attempting them. Its scores are not a claim about the agent.

## What is not here yet

- Running against a real Developer Edition org. The REST client is tested against the documented
  API shapes with a fake transport; the first live call is a smoke test.
- Live eval runs on Claude models for the published table.
- A web view of the approval queue. The CLI is the approval surface; the store is a folder of JSON
  files so a small page over it is a short job.
- Knowledge search is keyword ranking over article tags, titles and bodies. Against a large real
  knowledge base it should be replaced by the org's own search (SOSL) or an embedding index.
