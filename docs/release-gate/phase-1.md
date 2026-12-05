# Release gate, phase 1: versions and step records

2 December 2026. No model was called for this phase. Everything below was checked with the scripted
stand-in model, which answers the same way every time.

## The short version

Before a gate can block a bad change, two things must be true. It must know exactly which version of
the agent it is looking at, and it must be able to say where in a case things went wrong. This phase
adds both, without changing anything the agent does.

1. **The agent's instructions now live in files** (`prompts/`). Before, they were written inside the
   code. A person can now edit an instruction without touching code, and the gate can see that edit.
   The text the model receives is byte for byte the same as before (a test checks the hashes).
2. **Every release has a fingerprint.** A release is everything that decides the agent's behaviour:
   the four instruction files, the two rulebooks, the write policy, the help articles, the agent's
   code, the answer formats and the model setup (`releases/*.json`). The fingerprint is one hash over
   all of it. Change one character in any of them and the fingerprint changes; a test does exactly
   that for every watched file. Each step also gets its own fingerprint, so a change to the reply
   instructions alone shows that the triage step did not change and its stored answers can be reused.
3. **Every case leaves a step record (a trace).** It lists each Salesforce read and write, each model
   call (with its tokens), each policy check and each web request, nested in the order they
   happened. It holds record ids, rule ids, counts and hashes, never customer text: a test searches
   every trace for the cases' own sentences and finds none.
4. **Each step is scored.** From the trace and the case's labels, the eval says for each case whether
   the case was found, whether the right help article came back, how each triage vote answered,
   whether the draft proposed the right writes, and whether the policy refused what it should. It
   names the first step that went wrong.

## Checks

| Check | Result |
| --- | --- |
| Instruction text unchanged after the move | 6 of 6 hashes match |
| Fingerprint changes on a one character edit | every watched file |
| Scores with tracing on, against the main branch with no tracing | identical on all 52 cases, on both the in-memory and the practice server setups |
| Web requests in the traces against the practice server's own log | 710 and 710, none missing either way |
| Customer sentences found in any trace | 0 |
| Tests | 177 of 177 pass |

## How to use it

```
npx tsx src/cli.ts eval --release scripted --backend rest-mock --traces evals/traces/scripted
```

`--release` takes a file name from `releases/` (`production`, `test` or `scripted`) and records its
fingerprint in the results. `--traces` writes one file per case. The report ends with a short
section on the step records.

## Names used in the traces

Span names follow the OpenTelemetry conventions for AI systems (`invoke_agent`, `chat`,
`execute_tool`). Those conventions are still marked as in development upstream, so the names are
kept in `src/trace/wrap.ts` and the agent span in `src/evals/run.ts`, and nowhere else.

## What is not done yet

- The gate itself (`casepilot gate`): checking a release against its scorecard and blocking it. That
  is phase 2.
- The guarded write policy (`src/policy.ts`, `src/proposals.ts`) is not edited here. The tracer wraps
  it from outside, because the gateway project may move that code.
