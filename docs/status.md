# Status

| Date | What |
| --- | --- |
| 2026-11-05 | First build. Fixture org (8 accounts, 16 contacts, 12 articles, 40 cases), policy, proposal store with approval and audit, MCP server (10 tools), sub-agent with Anthropic and scripted models, CLI, eval harness, 33 tests, CI. Scripted eval: 35/40 category, 38/40 escalation, 5 forbidden writes attempted and 5 refused, 0 writes without approval. |

Not yet done:

- Smoke test against a real Salesforce Developer Edition org (`halyard seed`, then `run` and `approve` on one case).
- Live eval runs on Claude models for the published results table.
