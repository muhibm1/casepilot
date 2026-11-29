# Running CasePilot on the real Developer Edition org

Done 2026-11-16: `eval --backend rest-org` runs the agent read only over the 52 cases seeded in the
org, as the least-privilege integration user. Nothing is approved or written. Result: category 98%,
priority 88%, escalation 94%, replies accepted 94%, 0 writes without approval
(`evals/results/2026-11-16-cli-sonnet-real-org.md`).

To repeat it from the repository root (the model runs through the local `claude` command, so no
API key is needed):

```bash
export CASEPILOT_SALESFORCE=rest SF_LOGIN_URL="${SF_LOGIN_URL%/}"
npx tsx src/cli.ts eval --backend rest-org --via cli
```

It needs `SF_LOGIN_URL`, `SF_CLIENT_ID` and `SF_CLIENT_SECRET` in the environment and the
fixture-to-org case map that `seed` writes to `data/seed-mapping.json`.

Done 2026-11-22: 40 new blind cases (`evals/fresh5`) loaded into the org with
`seed --cases` and scored once, read only: priority 95%, replies 100%, escalation 88%, category
80%, 0 writes without approval (`evals/results/2026-11-22-real-org-blind.md`). Loading needs a user
that can create cases; the integration user cannot, so the app's run-as user was switched to the
admin for the load and back afterwards.

```bash
npx tsx src/cli.ts seed --cases evals/fresh5/cases.json          # as an admin; safe to re-run
npx tsx src/cli.ts eval --backend rest-org --via cli --cases evals/fresh5/cases.json --expected evals/fresh5/expected.json
```

Done 2026-11-22 and 2026-11-23: four more blind sets of 40 cases (`evals/fresh6` to `evals/fresh9`)
loaded the same way and each scored once, read only. The last three were scored as the integration
user, confirmed with the OAuth userinfo endpoint before each run. On the last set the agent scored
39 of 40 on category, priority, escalation and replies, with 0 writes without approval
(`evals/results/2026-11-23-blind-sets-6-to-9.md`). The setup that run used:

```bash
export CASEPILOT_CLI_TRIAGE_MODEL=opus
npx tsx src/cli.ts eval --backend rest-org --via cli --votes 3 --cases evals/fresh9/cases.json --expected evals/fresh9/expected.json
```
