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

Not done: loading the 40 `evals/fresh3` blind cases into the org. The integration user cannot
create cases, so that needs an admin login and a `--cases` option on `seed`. It would add a
real-org blind number but not change what the agent can do.
