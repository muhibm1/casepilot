# Halyard: integration guide for the Salesforce admin

This page is for the person who owns the Salesforce org. It says what Halyard needs, what it can
and cannot touch, what you will see in the org, and how to turn it off. You do not need to read any
code.

## What Halyard is

Halyard is a support assistant. It reads an open case, the account behind it, the account's other
cases and your knowledge articles, then drafts a reply and suggests what to change on the case. It
does not change anything itself. Every suggestion sits in a queue until a named person approves it,
and only then is it written to the org, once, with a record of who approved it and when.

## What it needs from the org

**A way to log in.** Create an External Client App (Setup, App Manager, New External Client App)
with the OAuth settings below, or a classic Connected App with the same settings.

| Setting | Value | Why |
| --- | --- | --- |
| Flow | Client Credentials | Halyard runs as a service, not as a person at a browser. |
| Run-as user | A dedicated integration user, for example "Halyard Integration" | So every write in the audit trail is attributable to Halyard, never to a human's login. |
| Scopes | `api` only | Halyard needs the REST API and nothing else: no `refresh_token`, no `full`, no `web`. |
| IP relaxation | Enforce IP restrictions | Add only the address Halyard runs from. |

Give Halyard the consumer key and secret through environment variables on the machine that runs it
(`SF_CLIENT_ID`, `SF_CLIENT_SECRET`, `SF_LOGIN_URL`). They are never written to a file in the
repository and never appear in a log line.

**A permission set for the run-as user.** The least that works:

| Object | Access | Fields |
| --- | --- | --- |
| Case | Read, Edit | Read all fields; edit `Status`, `Priority`, `Type` only |
| CaseComment | Read, Create | |
| EmailMessage | Read | |
| Account | Read | `Name`, `Type`, `Industry`, `NumberOfEmployees`, `Description`, owner |
| Contact | Read | `Name`, `Title`, `Email` |
| Knowledge (`Knowledge__kav`) | Read | Only if Lightning Knowledge is on; otherwise Halyard uses a local article file |

Halyard does not need Delete on anything, does not need Modify All, and does not need access to
Opportunities, Leads, Users or any other object.

**Three picklist values.** Halyard escalates by setting Case `Status` to `Escalated` and `Type` to
one of `Problem`, `Question`, `Feature Request`, `Legal Request`, `Billing`. If your org uses other
values, change the lists in `policy/default.json` under `update.allowed_fields`; Halyard refuses any
value not on that list before it reaches the API.

## What Halyard can write, and what it refuses

The allowlist is a plain file, `policy/default.json`, and it is the floor under every write:

- **Comments.** Up to 2,000 characters. Refused if they contain a phrase that commits another team:
  "full refund", "we will credit", "cancellation confirmed", "we have deleted", and the rest of the
  list in the file. Add your own.
- **Field updates.** Only `Status` (to `Working` or `Escalated`), `Priority` and `Type`, only to the
  listed values. Owner, Account, Contact, custom fields: refused.
- **Closing.** Only with reason Resolved (and only when the customer's own message says it is
  resolved), Duplicate, Spam or No response. Never when the case mentions a refund, a lawyer, a
  subpoena, privacy, data deletion or a cancellation.
- **Closed cases.** Never touched. A customer who writes on a closed case is asked to open a new one.

A refused write is not silently dropped. It is recorded in the audit log with the rule that refused
it, so you can see what the model tried.

## What you will see in the org

- Case comments created by the integration user. Public ones are the customer replies a person
  approved; private ones are internal notes.
- `Status`, `Priority` or `Type` changes by the integration user.
- On a close, a private comment "Closed: <reason>." followed by the note.

Everything else lives outside the org, in Halyard's own data folder:

- `data/proposals/` one file per suggested write with the model's reasoning and the evidence it
  cited, its status (pending, approved, rejected, applied, failed) and who decided.
- `data/audit/<caseId>.jsonl` one line per event for that case: agent run, write proposed, write
  refused (with rules), approved, rejected, applied, apply failed. Append-only.
- `data/runs/` the full record of each agent run: what it read, what it concluded, what it proposed.

## How approval works

```
halyard proposals            # the queue
halyard show prp_1a2b3c4d    # reasoning, evidence, exact text or fields
halyard approve prp_1a2b3c4d --by dana
halyard reject prp_1a2b3c4d --by dana --reason "tone"
```

Approval re-checks the policy against the live case first. If the case was closed, or a forbidden
phrase was added to the list, between the proposal and the approval, the write fails closed and the
reason is logged. A proposal applies once; approving it a second time does nothing.

## How to turn it off

- **Pause:** stop the process. Nothing in the org depends on Halyard running; pending proposals stay
  in the queue and can be approved or rejected later.
- **Lock the org:** in Setup, open the External Client App and either revoke the consumer secret or
  remove the `api` scope. Every call fails from that moment.
- **Remove:** deactivate the integration user and delete the app. The comments and field changes
  already made stay, attributed to the integration user, with Halyard's audit files as the record of
  who approved each one.

## Setting up a test org

A free Salesforce Developer Edition org is enough. Sign up at developer.salesforce.com/signup, create
the External Client App above, then from the repository:

```
HALYARD_SALESFORCE=rest SF_LOGIN_URL=https://<your-domain>.my.salesforce.com \
SF_CLIENT_ID=... SF_CLIENT_SECRET=... npx tsx src/cli.ts seed
```

`seed` creates the 8 fixture accounts, 16 contacts and 40 cases with their history, and saves the
map from fixture case numbers to the org's own case numbers in `data/seed-mapping.json`. Developer
Edition orgs have no Lightning Knowledge by default; Halyard then reads the twelve articles from
`fixtures/knowledge.json`. Everything in this guide was built and tested against a faithful
in-memory copy of these objects and against the documented REST API shapes; the first run against a
live org is a smoke test, and `docs/status.md` records when it has happened.
