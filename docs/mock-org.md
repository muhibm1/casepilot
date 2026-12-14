# The mock Salesforce org

## In plain words

CasePilot talks to Salesforce through Salesforce's REST API. Before a real org was connected, every
test of that path would have been a guess about how Salesforce answers. The mock org is a small
local web server that answers the same requests the way a brand-new Salesforce Developer Edition
org does: same login, same query language, same record ids, same permission checks, same error
codes. CasePilot cannot tell it apart from a real org at the level it works at.

Building it was worth more than the tests it enables. Running the agent through it found nine
things that would have gone wrong on the first day with a real org, listed below, all now fixed.
The full eval through the REST path now scores identically to the in-memory run on every case, and
CI checks that before every push.

It does not replace the first run against a real org. It narrows that run from "does any of this
work" to "do the few things the mock cannot know about this org hold" (the last section).

## How to use it

```
npx tsx src/cli.ts mock-org                      # starts on http://127.0.0.1:8787, prints the env lines
# in another shell, as the admin:
export CASEPILOT_SALESFORCE=rest SF_INSTANCE_URL=http://127.0.0.1:8787 SF_ACCESS_TOKEN='<printed token>'
npx tsx src/cli.ts seed
# then as the integration user, the way CasePilot runs in production:
export CASEPILOT_SALESFORCE=rest SF_LOGIN_URL=http://127.0.0.1:8787 SF_CLIENT_ID=mock-client-id SF_CLIENT_SECRET=mock-client-secret
unset SF_ACCESS_TOKEN SF_INSTANCE_URL
npx tsx src/cli.ts check-org
npx tsx src/cli.ts run 00001055                  # the injection case: fixture 00001030, renumbered by the org
npx tsx src/cli.ts eval --backend rest-mock      # the whole eval through the REST path
```

In code, `startMockServer()` in `src/salesforce/mock/server.ts` starts one on a free port; the tests
in `test/mock-org.test.ts` show every option.

## What it models

| Behavior | Why it matters to CasePilot |
| --- | --- |
| OAuth client-credentials token endpoint; `invalid_client` on a wrong secret; sessions that expire (`INVALID_SESSION_ID`) | The client logs in again on its own after a 401, once, and never logs the token. |
| SOQL: `SELECT` with relationship fields (`CreatedBy.Name`), `WHERE` with `AND`/`OR`/`NOT`, `=`, `!=`, `<`, `>`, `LIKE`, `IN`, `ORDER BY ... NULLS FIRST/LAST`, `LIMIT`, `OFFSET`, backslash escapes | Anything outside the subset fails with `MALFORMED_QUERY`, as Salesforce does, rather than being read loosely. |
| Paging: results over the batch size come with `nextRecordsUrl` | The client follows every page; a test runs with a batch size of 4. |
| 18-character ids with the real key prefixes (`001`, `003`, `500`, `00a`, `02s`) and checksum; 15 or 18 characters accepted; ids compare case-sensitively | `WHERE Id = '<15 chars>'` and `'<18 chars>'` find the same record; a malformed id is `INVALID_QUERY_FILTER_OPERATOR` or `MALFORMED_ID`. |
| Field metadata on Account, Contact, Case, CaseComment, EmailMessage, User and (when on) Knowledge__kav: createable, updateable, required, length, type, picklists, references | Writes fail with `INVALID_FIELD`, `REQUIRED_FIELD_MISSING`, `STRING_TOO_LONG`, `FIELD_INTEGRITY_EXCEPTION`, `INVALID_CROSS_REFERENCE_KEY`, `JSON_PARSER_ERROR`, with Salesforce's message text. |
| Field-level security for two users: the integration user has exactly the least-privilege permission set in `docs/admin-guide.md`; the admin can write everything | The integration user editing `Subject` gets `INVALID_FIELD_FOR_INSERT_UPDATE`; creating an Account gets `INSUFFICIENT_ACCESS_OR_READONLY`. `describe` reports createable and updateable as that user sees them. |
| System fields: `CaseNumber` auto-number, `IsClosed` and `ClosedDate` follow `Status`, `CreatedDate` set by the org | `CreatedDate` can be written on insert only with "Set Audit Fields upon Record Creation" on (`auditFields: true`). |
| A new Developer Edition org's sample data: 5 accounts and 26 cases numbered from 00001000 | Seeded cases are renumbered; the seed returns the mapping and the eval uses it. |
| The default picklist values of a new org (Case Priority has no `Critical`; Case Type is Mechanical, Electrical and so on), unrestricted by default, restricted on request | `restrictedPicklists: true` makes the org refuse a value outside the list with `INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST`. |
| Lightning Knowledge off by default (`Knowledge__kav` is `INVALID_TYPE`), on with `knowledge: [...]` | The client falls back to the local article file only on that error. |
| Daily API allowance (15,000 for Developer Edition) reported in `Sforce-Limit-Info` on every reply, `REQUEST_LIMIT_EXCEEDED` when spent | The client records usage; `check-org` reports what is left. |
| Faults: `unavailable` (503), `row-lock` (`UNABLE_TO_LOCK_ROW`), `lost-response` (the write commits, then the connection drops before the reply) | The cases a client has to survive without writing twice. |

## What it found

Each of these passed every test written against the earlier fake transport, and each would have
failed, or quietly done the wrong thing, against a real org.

1. **The seed script could not have run as the integration user.** The admin guide gives that user
   Edit on three Case fields only, and seeding creates accounts and cases. Seeding now runs with an
   admin's session (`SF_ACCESS_TOKEN` and `SF_INSTANCE_URL`, for example from `sf org display`),
   and the guide says so.
2. **Seeding twice would have doubled every case.** The seed now refuses an org that already has
   the fixture accounts, unless told `--force`.
3. **Customer emails would have arrived as support comments.** The seed wrote email history as
   case comments, so the agent would have read customer emails as its own team's notes, and the
   policy, which reads customer emails to decide whether a customer confirmed a fix, would never
   have seen them. Emails now go in as EmailMessage records, as Email-to-Case stores them, with a
   tagged-comment fallback the client reads back as email.
4. **Every case would have been created "now".** `CreatedDate` cannot be set without the audit-fields
   permission. The seed tries once, then creates without it and says so.
5. **A restricted picklist would have stopped the seed on its first account.** The seed put the
   customer tier (`Enterprise`) in Account Type, a standard picklist. Tier now goes in the account
   description only, and any value an org refuses is dropped from that one field with a note.
6. **One transient error would have switched off the org's knowledge base for good.** Any failed
   Knowledge query flipped the client to local articles for the rest of the process. Only "this
   org has no Knowledge object" does that now; a 503 is retried and then reported.
7. **No retries at all.** A 503 or a row lock failed the call outright. Reads and field updates
   (which land the same however many times they are sent) are now retried twice with backoff.
   Creates are never retried blindly.
8. **A lost reply would have invited a duplicate comment.** If the connection dropped after
   Salesforce saved an approved comment, the proposal was marked failed, and a person re-proposing
   it would post the comment twice. Approval now re-reads the case after any error that is not a
   clear refusal, and records the write as applied, once, when it is there.
9. **Approved writes the org would refuse.** Case Priority `Critical` and Case Types like
   `Legal Request` are not in a new org's lists. Unrestricted, the API accepts them as inactive
   values; restricted, it refuses them after a person has approved. `casepilot check-org` now
   compares the org's lists with the policy before go-live and says which values to add.

## What it does not model

These are the things the first real-org run has to check, because the mock cannot know them:

- **The org's own automation:** validation rules, flows, triggers, assignment and escalation rules,
  duplicate rules. Any of them can refuse or change a write the mock accepts.
- **Record access:** sharing rules, role hierarchy and org-wide defaults. The mock checks object and
  field permissions only; a real integration user might not see every case.
- **Email-to-Case being off.** In a real Developer Edition org, creating EmailMessage records may
  need Email-to-Case turned on. The seed falls back to tagged comments if the org refuses.
- **Search:** SOSL and Knowledge's own ranking. CasePilot uses SOQL plus its own keyword ranking.
- **Governor limits other than the daily request count**, the Composite and Bulk APIs, and API
  versions other than v62.0.
- **Login policies:** IP restrictions, the run-as user's profile settings, and the exact text of
  login errors beyond `invalid_client`.
