# Running CasePilot on the real Developer Edition org (to do, needs the admin login)

Everything below uses the subscription. No API key is needed.

1. Get an admin access token and the instance URL from the org (the admin guide, section
   "Seed as an admin", says how). Keep them in the shell only.
2. Check the org, seed it and run the agent on a case:

```bash
cd /home/user/casepilot
export CASEPILOT_SALESFORCE=rest SF_INSTANCE_URL=<instance url> SF_ACCESS_TOKEN=<admin token>
npx tsx src/cli.ts seed
unset SF_ACCESS_TOKEN
export SF_LOGIN_URL=https://<your-domain>.my.salesforce.com SF_CLIENT_ID=<id> SF_CLIENT_SECRET=<secret>
npx tsx src/cli.ts check-org
npx tsx src/cli.ts queue
```

3. `seed` saves the fixture-to-org case number map in `data/seed-mapping.json`. The 52 fixture
   cases score the same way against the org as against the fixtures, so the real-org run can be
   compared with the dev and held-out numbers in `docs/status.md`.

Not built yet: `seed` loads only the 52 fixture cases. Loading the 40 `evals/fresh3` blind cases
(and scoring them from the org) needs `seed` to accept a cases file. That is a small change; it
has not been made because it would not be exercised without the login.
