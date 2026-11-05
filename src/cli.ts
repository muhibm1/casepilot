import { parseArgs } from "node:util";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, FIXTURE_DIR, REPO_ROOT, openSalesforce, RestClient } from "./salesforce/index.js";
import { loadFixtureData } from "./salesforce/fixture.js";
import { notesForAccount, restConfigFromEnv } from "./salesforce/rest.js";
import { ProposalStore } from "./proposals.js";
import { defaultPolicyPath, loadPolicy } from "./policy.js";
import { runCase } from "./agent/run.js";
import { ScriptedCaseModel } from "./agent/scripted.js";
import { AnthropicCaseModel } from "./agent/anthropic.js";
import type { CaseModel } from "./agent/model.js";
import { runEval, writeEvalReport } from "./evals/run.js";
import type { Proposal } from "./types.js";

const HELP = `halyard: a support-case agent for Salesforce that proposes, never writes, until a person approves.

  halyard queue                      open cases in the org
  halyard run <caseNumber>           triage, draft and propose writes for one case, then stop
  halyard proposals [--status s]     list proposals (pending by default; --status all for everything)
  halyard show <proposalId>          one proposal with its rationale and evidence
  halyard approve <proposalId>       apply one proposal to Salesforce (re-checks policy first)
  halyard reject <proposalId>        reject one proposal
  halyard audit <caseNumber>         the audit log for a case
  halyard eval                       run the agent over the seeded cases and score it
  halyard seed                       create the fixture accounts, contacts and cases in a real org
  halyard reset                      forget fixture state, proposals, runs and audit under data/
  halyard mcp                        start the MCP server on stdio

Options: --model scripted|anthropic (default scripted; anthropic reads HALYARD_MODEL and the Anthropic SDK credentials)
         --by <name>  who approves or rejects (default $USER)
Environment: HALYARD_SALESFORCE=fixture|rest  HALYARD_DATA_DIR  SF_LOGIN_URL SF_CLIENT_ID SF_CLIENT_SECRET (or SF_ACCESS_TOKEN SF_INSTANCE_URL)`;

function pickModel(name: string | undefined): CaseModel {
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
    options: { model: { type: "string" }, by: { type: "string" }, status: { type: "string" }, out: { type: "string" }, only: { type: "string" }, help: { type: "boolean", short: "h" }, reason: { type: "string" } },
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

  if (cmd === "reset") {
    if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true });
    console.log(`Removed ${DATA_DIR}.`);
    return 0;
  }

  if (cmd === "eval") {
    const model = pickModel(values.model);
    const result = await runEval({ model, ...(values.only ? { only: values.only.split(",") } : {}) });
    const outDir = values.out ?? join(REPO_ROOT, "evals", "results");
    const paths = writeEvalReport(result, outDir);
    console.log(result.markdown);
    console.log(`\nWritten: ${paths.json}\n         ${paths.markdown}`);
    return 0;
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
      const model = pickModel(values.model);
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
      if (rec.proposals.length) console.log(`Next: halyard approve <id>   or   halyard reject <id>`);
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
    case "audit": {
      if (!arg) throw new Error("audit needs a case number.");
      const c = await sf.getCaseByNumber(arg);
      if (!c) throw new Error(`No case ${arg}.`);
      for (const e of store.readAudit(c.Id)) console.log(JSON.stringify(e));
      return 0;
    }
    case "seed": {
      if (sf.kind !== "rest") throw new Error("seed needs HALYARD_SALESFORCE=rest and the connection variables set.");
      await seed(sf as RestClient);
      return 0;
    }
    default:
      console.log(HELP);
      return 2;
  }
}

/** Creates the fixture accounts, contacts, cases and history in a real org. Case numbers are assigned by Salesforce, so the mapping is printed and saved. */
async function seed(sf: RestClient): Promise<void> {
  const data = loadFixtureData(FIXTURE_DIR);
  const accountIds = new Map<string, string>();
  const contactIds = new Map<string, string>();
  const mapping: Array<{ fixtureCaseNumber: string; orgCaseId: string }> = [];
  for (const a of data.accounts) {
    const id = await sf.create("Account", { Name: a.Name, Type: a.Tier__c, Industry: a.Industry, NumberOfEmployees: a.NumberOfEmployees, Description: notesForAccount(a) });
    accountIds.set(a.Id, id);
    console.log(`Account ${a.Name} -> ${id}`);
  }
  for (const k of data.contacts) {
    const id = await sf.create("Contact", { AccountId: accountIds.get(k.AccountId), FirstName: k.FirstName, LastName: k.LastName, Title: k.Title, Email: k.Email });
    contactIds.set(k.Id, id);
  }
  for (const c of data.cases) {
    const id = await sf.create("Case", { AccountId: accountIds.get(c.AccountId), ContactId: c.ContactId ? contactIds.get(c.ContactId) : null, Subject: c.Subject, Description: c.Description, Status: c.IsClosed ? "Closed" : c.Status === "Escalated" ? "Escalated" : c.Status, Priority: c.Priority, Origin: c.Origin ?? "Web", Type: c.Type });
    for (const h of c.History) {
      await sf.create("CaseComment", { ParentId: id, CommentBody: `[${h.Kind} from ${h.Author} at ${h.Date}] ${h.Body}`, IsPublished: h.Kind === "email" });
    }
    mapping.push({ fixtureCaseNumber: c.CaseNumber, orgCaseId: id });
    console.log(`Case ${c.CaseNumber} -> ${id}`);
  }
  const { writeFileSync, mkdirSync } = await import("node:fs");
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(join(DATA_DIR, "seed-mapping.json"), JSON.stringify(mapping, null, 2));
  console.log(`Seeded ${data.accounts.length} accounts, ${data.contacts.length} contacts, ${data.cases.length} cases. Mapping saved to data/seed-mapping.json.`);
  void readFileSync;
  void restConfigFromEnv;
}

const isMain = process.argv[1] !== undefined && /cli\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
