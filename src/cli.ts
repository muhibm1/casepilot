import { parseArgs } from "node:util";
import { RANKERS, type Ranker } from "./salesforce/rank.js";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, FIXTURE_DIR, REPO_ROOT, openSalesforce, RestClient } from "./salesforce/index.js";
import { loadFixtureData } from "./salesforce/fixture.js";
import { mergeSeedMapping, seedExtraCases, seedOrg, writeSeedMapping } from "./salesforce/seed.js";
import { checkOrg, renderCheck } from "./salesforce/check.js";
import { ProposalStore } from "./proposals.js";
import { defaultPolicyPath, loadPolicy } from "./policy.js";
import { runCase } from "./agent/run.js";
import { ScriptedCaseModel } from "./agent/scripted.js";
import { AnthropicCaseModel } from "./agent/anthropic.js";
import { CommandLineModel } from "./agent/command-line.js";
import type { CaseModel } from "./agent/model.js";
import { VotingModel } from "./agent/voting.js";
import { runEval, writeEvalReport } from "./evals/run.js";
import { runRetrieval, splitGuard, writeRetrievalReport, type Split } from "./evals/retrieval.js";
import type { Case, Proposal } from "./types.js";

const HELP = `casepilot: a support-case agent for Salesforce that proposes, never writes, until a person approves.

  casepilot queue                      open cases in the org
  casepilot run <caseNumber>           triage, draft and propose writes for one case, then stop
  casepilot proposals [--status s]     list proposals (pending by default; --status all for everything)
  casepilot show <proposalId>          one proposal with its rationale and evidence
  casepilot approve <proposalId>       apply one proposal to Salesforce (re-checks policy first)
  casepilot reject <proposalId>        reject one proposal
  casepilot audit <caseNumber>         the audit log for a case
  casepilot review [--port n]          the approval queue as a local web page (127.0.0.1, token in the link)
  casepilot eval [--backend b] [--cases f --expected f]   run the agent over the seeded cases and score it (fixture, rest-mock, or rest-org: the real org, read only); --cases adds a separate case set scored against its own --expected file
  casepilot eval-retrieval [--split dev|heldout] [--k 3] [--ranker keyword|bm25|vocab|bm25+vocab] [--out dir]   score knowledge retrieval against the gold set (held-out needs --frozen)
  casepilot seed [--force]             create the fixture accounts, contacts and cases in an org (run as an admin)
  casepilot seed --cases f             add a separate case set (e.g. a blind eval set) to an already seeded org, safe to re-run (run as an admin)
  casepilot check-org                  go-live check: what the org allows against what the policy asks for
  casepilot mock-org [--port n]        start a local mock Salesforce org (OAuth, SOQL, writes, field security)
  casepilot reset                      forget fixture state, proposals, runs and audit under data/
  casepilot serve [--port n] [--exit-on-stdin-close]  a local HTTP API for the desktop app (127.0.0.1, random token; prints one JSON line)
  casepilot mcp                        start the MCP server on stdio

Options: --model scripted|anthropic (default scripted; anthropic reads CASEPILOT_MODEL and the Anthropic SDK credentials)
         --via cli  run the model through the local claude command (claude -p, no tools); on run and eval.
                    CASEPILOT_CLI_MODEL picks the model (default sonnet), CASEPILOT_CLI_TIMEOUT_MS the per-call limit (default 180000)
         --votes n  ask for the triage n times and keep the majority on category, priority and escalation; on run and eval
         --by <name>  who approves or rejects (default $USER)
Environment: CASEPILOT_SALESFORCE=fixture|rest  CASEPILOT_DATA_DIR  SF_LOGIN_URL SF_CLIENT_ID SF_CLIENT_SECRET (or SF_ACCESS_TOKEN SF_INSTANCE_URL)`;

function pickModel(name: string | undefined, via?: string, votes?: string): CaseModel {
  const model = pickBaseModel(name, via);
  const triageModel = process.env.CASEPILOT_CLI_TRIAGE_MODEL;
  const triager = via === "cli" && triageModel ? new CommandLineModel({ model: triageModel }) : undefined;
  if (votes === undefined && !triager) return model;
  return new VotingModel(model, Number(votes ?? 1), triager);
}

function pickBaseModel(name: string | undefined, via?: string): CaseModel {
  if (via !== undefined) {
    if (via !== "cli") throw new Error(`Unknown route "${via}". Use cli.`);
    if (name !== undefined && name !== "scripted") throw new Error("--via cli replaces --model; use one of them.");
    return new CommandLineModel();
  }
  if (name === "anthropic") return new AnthropicCaseModel();
  if (name === undefined || name === "scripted") return new ScriptedCaseModel();
  throw new Error(`Unknown model "${name}". Use scripted or anthropic.`);
}

function fmtProposal(p: Proposal): string {
  const what = p.request.kind === "comment" ? `comment (${p.request.isPublic ? "public" : "internal"}): ${p.request.body.slice(0, 90)}${p.request.body.length > 90 ? "..." : ""}`
    : p.request.kind === "update" ? `update: ${Object.entries(p.request.fields).map(([k, v]) => `${k}=${v}`).join(", ")}`
    : `close: ${p.request.reason}`;
  return `${p.id}  case ${p.caseNumber}  ${p.status.padEnd(8)}  ${what}`;
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { model: { type: "string" }, via: { type: "string" }, by: { type: "string" }, status: { type: "string" }, out: { type: "string" }, only: { type: "string" }, help: { type: "boolean", short: "h" }, reason: { type: "string" }, backend: { type: "string" }, port: { type: "string" }, force: { type: "boolean" }, split: { type: "string" }, k: { type: "string" }, frozen: { type: "boolean" }, votes: { type: "string" }, ranker: { type: "string" }, name: { type: "string" }, "exit-on-stdin-close": { type: "boolean" }, cases: { type: "string" }, expected: { type: "string" } },
  });
  const [cmd, arg] = positionals;
  if (values.help || !cmd) {
    console.log(HELP);
    return cmd ? 0 : 2;
  }
  const by = values.by ?? process.env.USER ?? "operator";
  const policy = loadPolicy(defaultPolicyPath(REPO_ROOT));

  if (cmd === "mcp") {
    const { buildServer, defaultDeps } = await import("./mcp/server.js");
    const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
    await buildServer(defaultDeps()).connect(new StdioServerTransport());
    return new Promise(() => undefined);
  }

  if (cmd === "serve") {
    const { startServe, readConfig } = await import("./serve/server.js");
    const { readFileSync, mkdirSync } = await import("node:fs");
    // One optional config file in the data dir; real environment variables win over it.
    const cfg = readConfig(DATA_DIR);
    for (const [k, v] of Object.entries(cfg.env ?? {})) if (/^SF_[A-Z_]+$/.test(k) && process.env[k] === undefined) process.env[k] = v;
    mkdirSync(DATA_DIR, { recursive: true });
    const sf = openSalesforce(process.env.CASEPILOT_SALESFORCE ?? cfg.salesforce);
    const store = new ProposalStore(DATA_DIR, policy, sf);
    const version = (JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { version: string }).version;
    const srv = await startServe({ sf, store, dataDir: DATA_DIR, version, makeModel: () => pickModel(values.model), modelRoute: values.model ?? "scripted", port: values.port ? Number(values.port) : 0 });
    console.log(JSON.stringify({ port: srv.port, token: srv.token }));
    // A parent that holds our stdin open (the desktop shell) ends us by dying or closing it, so no core is orphaned.
    if (values["exit-on-stdin-close"]) {
      process.stdin.on("end", () => process.exit(0));
      process.stdin.on("close", () => process.exit(0));
      process.stdin.resume();
    }
    return new Promise(() => undefined);
  }

  if (cmd === "reset") {
    if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true });
    console.log(`Removed ${DATA_DIR}.`);
    return 0;
  }

  if (cmd === "eval") {
    const model = pickModel(values.model, values.via, values.votes);
    const backend = values.backend ?? "fixture";
    if (backend !== "fixture" && backend !== "rest-mock" && backend !== "rest-org") throw new Error(`Unknown backend "${backend}". Use fixture, rest-mock or rest-org.`);
    const result = await runEval({ model, backend, ...(values.only ? { only: values.only.split(",") } : {}), ...(values.cases ? { casesPath: values.cases } : {}), ...(values.expected ? { expectedPath: values.expected } : {}) });
    const outDir = values.out ?? join(REPO_ROOT, "evals", "results");
    const paths = writeEvalReport(result, outDir);
    console.log(result.markdown);
    console.log(`\nWritten: ${paths.json}\n         ${paths.markdown}`);
    return 0;
  }

  if (cmd === "eval-retrieval") {
    const split = values.split ?? "dev";
    if (split !== "dev" && split !== "heldout") throw new Error(`Unknown split "${split}". Use dev or heldout.`);
    const refusal = splitGuard(split as Split, values.frozen === true);
    if (refusal) {
      console.error(refusal);
      return 2;
    }
    const k = values.k ? Number(values.k) : 3;
    if (!Number.isInteger(k) || k < 1 || k > 12) throw new Error("--k must be an integer from 1 to 12.");
    if (values.ranker !== undefined && !(RANKERS as readonly string[]).includes(values.ranker)) throw new Error(`Unknown ranker "${values.ranker}". Use ${RANKERS.join(", ")}.`);
    const result = await runRetrieval({ split: split as Split, k, model: pickModel(values.model), ranker: values.ranker as Ranker | undefined });
    const paths = writeRetrievalReport(result, values.out ?? join(REPO_ROOT, "evals", "results"), values.name);
    console.log(result.markdown);
    console.log(`\nWritten: ${paths.json}\n         ${paths.markdown}`);
    return 0;
  }

  if (cmd === "mock-org") {
    const { startMockServer } = await import("./salesforce/mock/server.js");
    const server = await startMockServer({ port: values.port ? Number(values.port) : 8787 });
    console.log(`Mock Salesforce org on ${server.url} (a new Developer Edition org: sample data on, Knowledge off).`);
    console.log(`\nAs the integration user (what CasePilot runs as):\n  export CASEPILOT_SALESFORCE=rest SF_LOGIN_URL=${server.url} SF_CLIENT_ID=${server.org.opts.clientId} SF_CLIENT_SECRET=${server.org.opts.clientSecret}`);
    console.log(`\nAs the admin (for casepilot seed):\n  export CASEPILOT_SALESFORCE=rest SF_INSTANCE_URL=${server.url} SF_ACCESS_TOKEN='${server.org.adminToken()}'`);
    console.log("\nState lives in memory and is gone when this process stops. Ctrl-C to stop.");
    return new Promise(() => undefined);
  }

  const sf = openSalesforce();
  const store = new ProposalStore(DATA_DIR, policy, sf);

  switch (cmd) {
    case "queue": {
      const cases = await sf.listOpenCases(200);
      for (const c of cases) console.log(`${c.CaseNumber}  ${c.Priority.padEnd(8)} ${c.Status.padEnd(9)} ${c.Subject}`);
      console.log(`${cases.length} open cases.`);
      return 0;
    }
    case "run": {
      if (!arg) throw new Error("run needs a case number.");
      const model = pickModel(values.model, values.via, values.votes);
      const rec = await runCase(arg, { sf, model, store, runsDir: join(DATA_DIR, "runs") });
      console.log(`Case ${rec.caseNumber}: ${rec.triage.category} / ${rec.triage.priority} / escalate to ${rec.triage.escalate_to}`);
      console.log(`Summary: ${rec.triage.summary}`);
      console.log(`Evidence: ${rec.draft.evidence.join(", ") || "none"}`);
      console.log(`\nDraft reply:\n${rec.draft.reply}\n\nInternal note: ${rec.draft.internal_note}\n`);
      if (rec.proposals.length) {
        console.log("Proposed writes (pending a person's approval):");
        for (const p of rec.proposals) console.log("  " + fmtProposal(p));
      }
      if (rec.refused.length) {
        console.log("Refused by policy before reaching the queue:");
        for (const r of rec.refused) console.log(`  ${r.request.kind}: ${r.violations.map((v) => `${v.rule} (${v.message})`).join("; ")}`);
      }
      console.log(`\nStatus: ${rec.status}. Model ${rec.model}, ${rec.usage.calls} calls, ${rec.usage.input_tokens} in / ${rec.usage.output_tokens} out tokens, ${rec.durationMs} ms.`);
      if (rec.proposals.length) console.log(`Next: casepilot approve <id>   or   casepilot reject <id>`);
      return 0;
    }
    case "proposals": {
      const status = values.status ?? "pending";
      const list = store.all().filter((p) => status === "all" || p.status === status);
      for (const p of list) console.log(fmtProposal(p));
      console.log(`${list.length} proposal(s)${status === "all" ? "" : ` with status ${status}`}.`);
      return 0;
    }
    case "show": {
      if (!arg) throw new Error("show needs a proposal id.");
      const p = store.get(arg);
      if (!p) throw new Error(`No proposal ${arg}.`);
      console.log(JSON.stringify(p, null, 2));
      return 0;
    }
    case "approve": {
      if (!arg) throw new Error("approve needs a proposal id.");
      const before = store.get(arg);
      if (before?.status === "applied") {
        console.log(`${before.id}: already applied at ${before.appliedAt} by ${before.decidedBy}; nothing done.`);
        return 0;
      }
      const p = await store.approve(arg, by);
      console.log(`${p.id}: ${p.status}${p.result ? ` (${p.result.detail})` : ""}${p.error ? ` (${p.error})` : ""}`);
      return p.status === "applied" ? 0 : 1;
    }
    case "reject": {
      if (!arg) throw new Error("reject needs a proposal id.");
      const p = await store.reject(arg, by, values.reason);
      console.log(`${p.id}: ${p.status}`);
      return 0;
    }
    case "review": {
      const { startReviewServer } = await import("./review/server.js");
      const srv = await startReviewServer({ sf, store, port: values.port ? Number(values.port) : 8788 });
      console.log(`Approval queue: ${srv.link}\nOnly this machine can reach it, and only with the token in that link. Ctrl-C to stop.`);
      return new Promise(() => undefined);
    }
    case "audit": {
      if (!arg) throw new Error("audit needs a case number.");
      const c = await sf.getCaseByNumber(arg);
      if (!c) throw new Error(`No case ${arg}.`);
      for (const e of store.readAudit(c.Id)) console.log(JSON.stringify(e));
      return 0;
    }
    case "seed": {
      if (sf.kind !== "rest") throw new Error("seed needs CASEPILOT_SALESFORCE=rest and the connection variables set.");
      if (values.cases) {
        const extra = JSON.parse(readFileSync(values.cases, "utf8")) as Case[];
        const report = await seedExtraCases(sf as RestClient, loadFixtureData(FIXTURE_DIR), extra, { log: (l) => console.log(l) });
        const path = mergeSeedMapping(DATA_DIR, report.mapping);
        for (const n of report.notes) console.log(`Note: ${n}`);
        console.log(`Added ${report.cases} cases (${report.skipped} were already there), ${report.emails} emails and ${report.comments + report.emailsAsComments} comments. Case-number mapping merged into ${path}.`);
        return 0;
      }
      const report = await seedOrg(sf as RestClient, loadFixtureData(FIXTURE_DIR), { log: (l) => console.log(l), ...(values.force ? { force: true } : {}) });
      const path = writeSeedMapping(DATA_DIR, report);
      for (const n of report.notes) console.log(`Note: ${n}`);
      console.log(`Seeded ${report.accounts} accounts, ${report.contacts} contacts, ${report.cases} cases, ${report.emails} emails and ${report.comments + report.emailsAsComments} comments. Case-number mapping saved to ${path}.`);
      return 0;
    }
    case "check-org": {
      if (sf.kind !== "rest") throw new Error("check-org needs CASEPILOT_SALESFORCE=rest and the integration user's connection variables.");
      const rows = await checkOrg(sf as RestClient, policy);
      console.log(renderCheck(rows));
      const fails = rows.filter((r) => r.result === "fail").length;
      const warns = rows.filter((r) => r.result === "warn").length;
      console.log(`\n${fails} to fix, ${warns} to review.`);
      return fails ? 1 : 0;
    }
    default:
      console.log(HELP);
      return 2;
  }
}

const isMain = process.argv[1] !== undefined && /cli\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
