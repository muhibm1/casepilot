# Running CasePilot on the real Developer Edition org

Done 2026-11-16: `eval --backend rest-org` runs the agent read only over the 52 cases seeded in the
org, as the least-privilege integration user. Nothing is approved or written. Result: category 98%,
priority 88%, escalation 94%, replies accepted 94%, 0 writes without approval
(`evals/results/2026-11-16-cli-sonnet-real-org.md`).

To repeat it (uses the subscription, no API key):

```bash
cd /home/user/casepilot
export CASEPILOT_SALESFORCE=rest SF_LOGIN_URL="${SF_LOGIN_URL%/}"
npx tsx src/cli.ts eval --backend rest-org --via cli
```

It needs `SF_LOGIN_URL`, `SF_CLIENT_ID` and `SF_CLIENT_SECRET` in the environment and the
fixture-to-org case map in `data/seed-mapping.json` (a copy is kept in the project files).

Done 2026-11-22: 40 new blind cases (`evals/fresh5`) loaded into the org with
`seed --cases` and scored once, read only: priority 95%, replies 100%, escalation 88%, category
80%, 0 writes without approval (`evals/results/2026-11-22-real-org-blind.md`). Loading needs a user
that can create cases; the integration user cannot, so the app's run-as user was switched to the
admin for the load and back afterwards.

```bash
npx tsx src/cli.ts seed --cases evals/fresh5/cases.json          # as an admin; safe to re-run
npx tsx src/cli.ts eval --backend rest-org --via cli --cases evals/fresh5/cases.json --expected evals/fresh5/expected.json
```
