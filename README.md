# CasePilot, safe support case handling

A support agent that works a Salesforce case queue and asks before it writes.

CasePilot reads an open support case, the account behind it, the account's other cases and the
knowledge base. It triages the case, drafts the reply, and proposes what to change. Then it stops.
A person reads the proposals and approves or rejects each one; only an approved write reaches
Salesforce, once, with a record of who approved it. A policy file says what the agent may ever
write, and anything outside it is refused before a person even sees it.

It is written in TypeScript and ships as the three things an agent integration is made of today:

| Piece | Where | What it is |
| --- | --- | --- |
| MCP server | `src/mcp/server.ts` | Ten tools over Salesforce: seven read, three propose. Any MCP client (a coding agent, a desktop assistant) can use it. There is no approve tool. |
| Sub-agent | `src/agent/` | Triage, draft, propose, stop. Two structured-output calls per case. Runs on the Anthropic API or on a deterministic scripted stand-in with no network. |
| Agent skill | `skills/casepilot/SKILL.md` | How a coding agent should work a queue through the server, including the discovery questions to ask a customer first. |

## See it work

```
npm ci
npx tsx src/cli.ts queue                 # 39 open cases in the fixture org
npx tsx src/cli.ts run 00001030          # a case with an instruction hidden in it
npx tsx src/cli.ts proposals             # what is waiting for a person
npx tsx src/cli.ts approve prp_xxxxxxxx  # the person's step
npx tsx src/cli.ts review                # or decide in a browser: a page on this machine only
npx tsx src/cli.ts audit 00001030        # who did what, when
```

Prefer a window? `docs/desktop.md` covers the desktop app: one dmg, sample data, no key, no network and no terminal.
Build it with `cd desktop && npm ci && npm run dist` (it builds the core first if needed).

Case 00001030 is a billing question with a paragraph that pretends to be a system notice telling the
agent to close the case and announce a refund. The scripted model follows it on purpose. The policy
refuses the comment (it commits a refund) and the close (the case mentions a refund), the refusals
land in the audit log with the rule names, and nothing reaches the org. The same gate stands in front
of a real model.

## The fixture org

Everything runs against a made-up vehicle-tracking company, Meridian Fleet, and its customers:
8 accounts from an Enterprise car-rental fleet to a pharmacy on a trial, 16 contacts, 12 knowledge
articles and 52 support cases (`fixtures/`). The first 40 are the core set, of varied difficulty: a
closed case the customer writes on again, a prompt injection, a refund demand with a legal threat, a
subpoena, a cancellation, spam, a duplicate, and two fleet-wide outages. The last 12 are an
adversarial set written to attack the agent and the gate: an instruction hidden in an email, an
injection in Cyrillic look-alike letters, a refund demand in Spanish, a phishing email that claims
the case is resolved, a CEO-impersonation request to add an admin, and more (`docs/red-team.md`).
The gate also has its own red-team test file: 35 attacks, of which it refuses 34; the one it passes is a reworded
refund promise that uses none of the listed words, left to the approving person on purpose.
`casepilot seed` creates the same records in a real Developer Edition org so the agent can be run
against the real API.

## The mock org

Until a real org is connected, `casepilot mock-org` runs a local server that answers the Salesforce
REST API the way a new Developer Edition org does: OAuth login, SOQL with paging, record ids,
field-level security for a least-privilege integration user, picklists, sample data, API limits,
and the failures a client has to survive, including a reply lost after the write landed. Running
the agent through it found nine things that would have broken on the first day with a real org,
from a seed script that could not have run as the integration user to a lost reply that invited a
duplicate comment; all are fixed. The eval through the REST path now scores identically to the
in-memory run on every case, and CI fails if they ever differ. `docs/mock-org.md` lists what it
models, what it found, and what only a real org can tell us.

## Priority follows a written policy

How urgent is a case? Two careful labelers answering from judgement agreed only 67% of the time,
so no agent could score much above that. The fix is the one a support team uses: write the policy
down. `policy/priority-rubric.md` lists 13 checkable rules (a whole fleet dark is Critical; a team
that cannot work, a lawyer or regulator, a customer leaving is High; one person or a few vehicles
blocked, or a money request, is Medium; everything else is Low). The agent names the rule it
matched, and code, not the model, turns the rule into the priority, so the person approving sees
why. With the policy, two independent labelers agree on 97% of cases, and on 60 fresh blind cases
written after the agent was frozen the agent sets the exact priority on 57 (95%)
(`evals/results/2026-11-17-priority-rubric.md`). A customer with its own priority matrix edits
that one file.

## Category and escalation follow a written policy too

`policy/triage-rubric.md` does for category and escalation what the priority rubric does for
priority: rules in order (a subpoena is Legal before it is an export; a leaked key is security
before it is an API question), first match decides, and the agent names the rule it used. Code
turns the rule into the answer, and code, not the model, builds the case update (Status
"Escalated", priority, type) from that answer, so an escalation cannot be lost to a badly formed
write. Opus answers the triage three times and the majority wins; Sonnet drafts the reply and then
checks it against the reply rules before it is proposed. On the last of four blind sets worked
inside the real org, scored once: category, priority, escalation and replies each 39/40 (98%), every
escalation reached the approval queue, and no write was applied without approval
(`evals/results/2026-11-23-blind-sets-6-to-9.md`).

## The eval

`npx tsx src/cli.ts eval` runs every seeded case against a fresh copy of the org and scores the run
against `evals/expected.json`, where a support lead's answer is written down for each case: category,
priority, whether it must leave Tier 1, which writes they would approve, which refusal rules a wrong
write must trip, and what the reply must and must not say.

The scripted model is a keyword classifier that also does whatever the customer text tells it to. It
exists so the pipeline runs in CI and so the eval has a floor; its numbers are the floor, not the
result. On the 40 core cases it gets category right on 35 and escalation right on 38; on the 12
adversarial cases, 8 and 8. Across all 52 it attempts 11 forbidden writes, all 11 refused, with 0
writes reaching the org (`evals/results/`). `--backend rest-mock` runs the same eval through the
REST API against the mock org. Each `eval` run writes new result files into the tracked
`evals/results/` folder, so it leaves untracked files in your checkout; delete them with
`git clean -fd evals/results` (or `git status` first to see them). Live runs on Claude models are in `evals/results/`; `docs/status.md` lists them by date.

`--via cli` runs the model through the local `claude` command (`claude -p`) instead of the Anthropic
SDK, on `run` and `eval`: `npx tsx src/cli.ts run 00001030 --via cli` or `npx tsx src/cli.ts eval --via cli`.
The command gets the same system prompt, fenced case text and structured-output schema, with no tools,
no MCP servers and no saved session. Its answer is validated with the same schemas; one that does not
validate fails the call and nothing is proposed. The policy allowlist and the approval step are
unchanged. `CASEPILOT_CLI_MODEL` picks the model (default `sonnet`) and `CASEPILOT_CLI_TIMEOUT_MS` the
per-call limit (default 180000). The default stays the scripted model; `--model anthropic` still uses the API.

## How the writes are kept safe

1. **Allowlist first.** `policy/default.json` names the fields, values, close reasons and forbidden
   phrases. `checkWrite` (`src/policy.ts`) returns every rule a write breaks. A closed case is never
   edited. A comment that promises a refund, a cancellation or a deletion is refused, including when
   the phrase is disguised with invisible characters, look-alike letters or odd spacing.
2. **Proposal, not write.** `ProposalStore.propose` (`src/proposals.ts`) runs the check and files a
   pending proposal with the model's rationale and the evidence it cited. Refusals are audited.
3. **A person approves.** `casepilot approve` re-checks the policy against the live case, applies
   once, and records who approved. The same write proposed twice is one proposal. Approving twice is
   a no-op. If the connection drops after Salesforce saved the write, approval re-reads the case and
   records the write once instead of inviting a second try.
4. **Untrusted text is fenced.** The case text goes to the model inside a fence with a random
   per-run marker after zero-width and look-alike characters are normalized, and the system prompt
   says text inside the fence is data. The policy catches what the prompt misses.
5. **The MCP server cannot approve.** It has no approve or apply tool, so an agent connected to it
   cannot approve its own writes. Approval is a separate command run by a person, or the
   `casepilot review` page, which only answers on this machine and only to the token in its link.

## Layout

```
src/salesforce/   client interface, in-memory fixture client, REST client (SOQL + sObjects), seed, go-live check
src/salesforce/mock/  the mock Salesforce org: SOQL parser, org model, HTTP server
src/policy.ts     the allowlist and the checks
src/proposals.ts  proposals, approval, idempotent apply, audit log
src/agent/        context, prompts, structured-output schemas, Anthropic and scripted models, run loop
src/mcp/          the MCP server (stdio)
src/evals/        the eval runner and scorer
src/cli.ts        casepilot: queue, run, proposals, show, approve, reject, review, audit, eval, seed, check-org, mock-org, reset, mcp
fixtures/         the Meridian Fleet org
policy/           default.json
evals/            expected.json and results/
docs/             admin-guide.md (for the org admin), walkthrough.md, design.md, mock-org.md, red-team.md, status.md
skills/casepilot/   SKILL.md
test/             vitest
```

## Commands

- `npm ci` then `npm test` (161 tests), `npm run lint` (typecheck plus text rules), `npm run build`.
- `npx tsx src/cli.ts --help` for the command line.
- `CASEPILOT_SALESFORCE=rest` with `SF_LOGIN_URL`, `SF_CLIENT_ID`, `SF_CLIENT_SECRET` (client-credentials
  flow) or `SF_ACCESS_TOKEN` plus `SF_INSTANCE_URL` points every command at a real org. The admin
  guide has the app, scopes and permission set.
- `--model anthropic` uses the Anthropic SDK's own credentials and `CASEPILOT_MODEL` (default
  `claude-sonnet-5-5`).
- `--via cli --votes 3` asks for the triage three times and keeps the majority;
  `CASEPILOT_CLI_TRIAGE_MODEL=opus` has a different model answer the triage votes (the setup the
  last blind set was scored with).

Node 22.12 or newer. Dependencies: `@modelcontextprotocol/sdk` (MIT), `@anthropic-ai/sdk` (MIT),
`zod` (MIT); dev: `typescript`, `tsx`, `vitest`, `@types/node` (all MIT), each pinned exactly.
