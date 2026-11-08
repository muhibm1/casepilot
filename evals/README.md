# Evals

- `expected.json`: the support lead's answer for each seeded case.
- `results/`: written reports from each eval run.
- `retrieval/`: the knowledge-retrieval gold set and its notes.

## Choosing the model

`npx tsx src/cli.ts eval` scores the scripted model by default. Two other routes:

- `--model anthropic`: the Anthropic SDK (reads `CASEPILOT_MODEL` and the SDK credentials).
- `--via cli`: the local `claude` command, run non-interactively (`claude -p`) with the repo's
  structured-output schemas, no tools and no MCP servers. `CASEPILOT_CLI_MODEL` sets the model
  (default `sonnet`); `CASEPILOT_CLI_TIMEOUT_MS` sets the per-call limit (default 180000).

An answer that does not validate against the schema fails that case's call and proposes nothing.
Writes still pass the policy allowlist and still wait for a person's approval.
Reports are named after the model that ran, for example `cli:sonnet`.
