# CasePilot: integration guide for the Salesforce admin

This page is for the person who owns the Salesforce org. It says what CasePilot needs, what it can
and cannot touch, what you will see in the org, and how to turn it off. You do not need to read any
code.

## What CasePilot is

CasePilot is a support assistant. It reads an open case, the account behind it, the account's other
cases and your knowledge articles, then drafts a reply and suggests what to change on the case. It
does not change anything itself. Every suggestion sits in a queue until a named person approves it,
and only then is it written to the org, once, with a record of who approved it and when.

## What it needs from the org

**A way to log in.** Create an External Client App (Setup, App Manager, New External Client App)
with the OAuth settings below, or a classic Connected App with the same settings.

| Setting | Value | Why |
| --- | --- | --- |
| Flow | Client Credentials | CasePilot runs as a service, not as a person at a browser. |
| Run-as user | A dedicated integration user, for example "CasePilot Integration" | So every write in the audit trail is attributable to CasePilot, never to a human's login. |
| Scopes | `api` only | CasePilot needs the REST API and nothing else: no `refresh_token`, no `full`, no `web`. |
| IP relaxation | Enforce IP restrictions | Add only the address CasePilot runs from. |

Give CasePilot the consumer key and secret through environment variables on the machine that runs it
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
| Knowledge (`Knowledge__kav`) | Read | Only if Lightning Knowledge is on; otherwise CasePilot uses a local article file |

CasePilot does not need Delete on anything, does not need Modify All, and does not need access to
Opportunities, Leads, Users or any other object.

It does not need to change a case's owner either. Field-level security does not control that, and
the API cannot show it: a user can reassign cases when Case sharing is Public Read/Write/Transfer, or
when it holds the Transfer Cases permission. Set Case to Public Read/Write in Setup, Sharing
Settings, and leave Transfer Cases off. CasePilot's policy never writes `OwnerId` either way. It does
not need View Setup and Configuration: without it `/limits` is closed, and the check reads the daily
allowance from the usage header every API response carries instead.

**Three picklist values.** CasePilot escalates by setting Case `Status` to `Escalated` and `Type` to
one of `Problem`, `Question`, `Feature Request`, `Legal Request`, `Billing`. If your org uses other
values, change the lists in `policy/default.json` under `update.allowed_fields`; CasePilot refuses any
value not on that list before it reaches the API.

## What CasePilot can write, and what it refuses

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

Everything else lives outside the org, in CasePilot's own data folder:

- `data/proposals/` one file per suggested write with the model's reasoning and the evidence it
  cited, its status (pending, approved, rejected, applied, failed) and who decided.
- `data/audit/<caseId>.jsonl` one line per event for that case: agent run, write proposed, write
  refused (with rules), approved, rejected, applied, apply failed. Append-only.
- `data/runs/` the full record of each agent run: what it read, what it concluded, what it proposed.

## How approval works

```
casepilot proposals            # the queue
casepilot show prp_1a2b3c4d    # reasoning, evidence, exact text or fields
casepilot approve prp_1a2b3c4d --by dana
casepilot reject prp_1a2b3c4d --by dana --reason "tone"
```

Approval re-checks the policy against the live case first. If the case was closed, or a forbidden
phrase was added to the list, between the proposal and the approval, the write fails closed and the
reason is logged. A proposal applies once; approving it a second time does nothing.

For someone who would rather not use a terminal, `casepilot review` serves the same queue as a page:
each case with what the customer wrote, every proposed write with its reasoning and evidence, and an
Approve and a Reject button. It goes through the same approve and reject steps, so the re-check, the
single write and the audit record are the same. It is locked down on purpose:

- It listens on 127.0.0.1 only and refuses a request addressed to any other host name, so another
  machine, or a web page using a rebound domain name, cannot reach it.
- The page needs the token in the link it prints; each run makes a new one.
- A decision needs that token in a request header and a JSON body, which a form or link on another
  site cannot send. It also needs a name, which goes into the audit record.
- Everything from Salesforce or the model is shown as text, never as markup, and the page runs no
  script but its own.

## How to turn it off

- **Pause:** stop the process. Nothing in the org depends on CasePilot running; pending proposals stay
  in the queue and can be approved or rejected later.
- **Lock the org:** in Setup, open the External Client App and either revoke the consumer secret or
  remove the `api` scope. Every call fails from that moment.
- **Remove:** deactivate the integration user and delete the app. The comments and field changes
  already made stay, attributed to the integration user, with CasePilot's audit files as the record of
  who approved each one.

## Before go-live: the org check

Run this as the integration user, with the same three variables CasePilot will run with:

```
CASEPILOT_SALESFORCE=rest SF_LOGIN_URL=https://<your-domain>.my.salesforce.com \
SF_CLIENT_ID=... SF_CLIENT_SECRET=... npx tsx src/cli.ts check-org
```

It reads metadata only and writes nothing. It confirms the login works, the integration user can
edit `Status`, `Priority` and `Type` and add case comments, and nothing more on Case; that every
value the policy may write exists in your picklists; whether Knowledge is on; and how much of the
daily API allowance is left. Each line that is not a pass says what to change in Setup. A new
Developer Edition org has no `Critical` priority and none of the Case Types the policy uses
(`Problem`, `Question`, `Feature Request`, `Legal Request`, `Billing`): add them, or edit the
policy to use your values. If your org restricts those picklists, this check fails until you do,
because otherwise a write a person approves would be refused by the org afterwards.

## Setting up a test org

A free Salesforce Developer Edition org is enough. Sign up at developer.salesforce.com/signup and
create the External Client App above.

**Seed as an admin, not as the integration user.** Seeding creates accounts, contacts and cases,
which the least-privilege integration user rightly cannot do. Use your own admin session, for
example from the Salesforce CLI:

```
sf org login web --alias casepilot-dev
sf org display --target-org casepilot-dev     # shows the access token and instance URL
CASEPILOT_SALESFORCE=rest SF_ACCESS_TOKEN=<token> SF_INSTANCE_URL=<instance url> npx tsx src/cli.ts seed
```

Then switch back to the integration user's three variables for everything else.

`seed` creates the 8 fixture accounts, 16 contacts and 52 cases with their history, and saves the
map from fixture case numbers to the org's own case numbers in `data/seed-mapping.json` (a new org
already has sample cases, so the numbers differ). It refuses to run into an org that is already
seeded. Three settings change what it can keep, and it says which applied:

- **Set Audit Fields upon Record Creation** (Setup, User Interface): on, cases keep the fixtures'
  creation dates; off, they carry the time of seeding.
- **Email-to-Case** (Setup, Email-to-Case): on, customer emails are stored as emails; off, they are
  stored as comments tagged with their author and time, which CasePilot reads back as emails.
- **Restricted picklists:** a value your org refuses (a customer tier in Account Type, a Case Type)
  is left out of that one field, with a note.

Developer Edition orgs have no Lightning Knowledge by default; CasePilot then reads the twelve
articles from `fixtures/knowledge.json`.

Everything in this guide has been run end to end against a local mock of a new Developer Edition
org (`docs/mock-org.md`), which answers the REST API with the same ids, permission checks and
errors. The first run against a live org is the check on what the mock cannot know: your
validation rules, flows, sharing and login policies. `docs/status.md` records when it has happened.
