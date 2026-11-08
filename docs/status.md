# Status

| Date | What |
| --- | --- |
| 2026-11-05 | First build. Fixture org (8 accounts, 16 contacts, 12 articles, 40 cases), policy, proposal store with approval and audit, MCP server (10 tools), sub-agent with Anthropic and scripted models, CLI, eval harness, 33 tests, CI. Scripted eval: 35/40 category, 38/40 escalation, 5 forbidden writes attempted and 5 refused, 0 writes without approval. |
| 2026-11-05 | Mock Salesforce org (`docs/mock-org.md`): OAuth, SOQL with paging, ids, field-level security, picklists, sample data, API limits and faults. Running the agent through it found and fixed nine first-day failures (seed needed an admin, emails stored as comments, no retries, a lost reply inviting a duplicate comment, and more). `casepilot check-org` go-live check. Scripted eval through the REST path matches the in-memory eval on every case; CI enforces it. |
| 2026-11-05 | Adversarial set: 12 new cases (52 in all) and a 38-attack red-team suite on the policy gate (`docs/red-team.md`). Six gaps fixed, among them disguised phrases (zero-width, look-alike letters, spacing) and a forged "customer confirmed" in an injected notice that let a close reach the queue. Scripted eval, 52 cases: core 35/40 category and 38/40 escalation; adversarial 8/12 and 8/12; 11 forbidden writes attempted, 11 refused, 0 writes without approval. 99 tests. |
| 2026-11-06 | `casepilot review`: the approval queue as a page on the reviewer's own machine (127.0.0.1 only, Host header checked, token in the link, JSON-only decisions with the deciding person's name, all text escaped, strict content policy). Same approve and reject path as the command line. 108 tests. |

Not yet done:

- Smoke test against a real Salesforce Developer Edition org (`casepilot seed` as an admin, `casepilot check-org`, then `run` and `approve` on one case). The mock org has run this sequence end to end; the live run checks the org's own automation, sharing and login policies.
- Live eval runs on Claude models for the published results table.
