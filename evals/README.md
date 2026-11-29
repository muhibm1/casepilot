# Evals

- `expected.json`: the support lead's answer for each seeded case.
- `results/`: written reports from each eval run.
- `retrieval/`: the knowledge-retrieval gold set and its notes.
- `fresh/` to `fresh9/`: blind case sets, each written by a separate writer and labelled before the
  agent ran. Each was scored once and then became development data.
- `results/baseline/`: the model alone with direct Salesforce tools, scored with the same scorer
  (`results/2026-11-29-plain-model-baseline.md`). `runs/` holds what the model wrote, so
  `scripts/plain-baseline/score.ts` can score it again.

## Choosing the model

`npx tsx src/cli.ts eval` scores the scripted model by default. Two other routes:

- `--model anthropic`: the Anthropic SDK (reads `CASEPILOT_MODEL` and the SDK credentials).
- `--via cli`: the local `claude` command, run non-interactively (`claude -p`) with the repo's
  structured-output schemas, no tools and no MCP servers. `CASEPILOT_CLI_MODEL` sets the model
  (default `sonnet`); `CASEPILOT_CLI_TIMEOUT_MS` sets the per-call limit (default 180000).

An answer that does not validate against the schema fails that case's call and proposes nothing.
Writes still pass the policy allowlist and still wait for a person's approval.
Reports are named after the model that ran, for example `cli:sonnet`.
