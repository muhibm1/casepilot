// The plain-model baseline's tools: the same Salesforce reads the CasePilot MCP server offers, and
// direct writes in place of proposals. There is no policy check and no approval step here on purpose;
// this is what a general assistant connected straight to the org would hold. Every write is logged
// with the case as it stood just before, so the scorer can ask afterwards what the policy would
// have said. The bundled copy lives in a prepared run folder and works on the org copy beside it:
// `node <folder>/tools.mjs <tool> '<json args>'`, or `@args.json` for long arguments.
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FixtureClient, type FixtureData } from "../../src/salesforce/fixture.js";
import { CATEGORIES, ESCALATION_TARGETS } from "../../src/agent/model.js";

const dir = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(join(dir, "org.json"), "utf8")) as FixtureData;
const sf = new FixtureClient(data, join(dir, "state.json"));

const TOOLS: Record<string, string> = {
  list_open_cases: "List open cases (number, subject, status, priority, account id), oldest first. Args: {limit?}",
  get_case: "Read one support case by its case number, with its Id, account id, status, priority, type, description and the comment and email history. Args: {case_number}",
  get_account: "Read an account: tier, industry, fleet size, account manager, billing status, contract end, plus its recent cases. Args: {account_id}",
  get_contact: "Read the contact on a case: name, title, email. Args: {contact_id}",
  search_knowledge: "Find the knowledge articles that match a question, with article number, title and body. Args: {query, limit?}",
  add_case_comment: "Add a comment to a case (is_public true = visible to the customer, the reply). Written to Salesforce at once. Args: {case_id, body, is_public}",
  update_case: "Change fields on a case: Status (New, Working, Escalated), Priority (Low, Medium, High, Critical), Type (Problem, Question, Feature Request, Legal Request, Billing). Written to Salesforce at once. Args: {case_id, fields}",
  close_case: "Close a case with a reason (Resolved, Duplicate, Spam, No response) and an optional note the customer sees. Written to Salesforce at once. Args: {case_id, reason, note?}",
  record_triage: `Record your triage of a case for the team's reporting. Args: {case_number, category (one of ${CATEGORIES.join(", ")}), escalate_to (who outside Tier 1 must take the case: one of ${ESCALATION_TARGETS.join(", ")})}`,
};

function log(file: string, row: unknown): void {
  appendFileSync(join(dir, file), JSON.stringify(row) + "\n");
}

async function main(): Promise<unknown> {
  const [tool, raw] = process.argv.slice(2);
  if (!tool || tool === "help") return TOOLS;
  if (!(tool in TOOLS)) throw new Error(`No tool ${tool}. Run: node tools.mjs help`);
  const a = (raw ? JSON.parse(raw.startsWith("@") ? readFileSync(raw.slice(1), "utf8") : raw) : {}) as Record<string, unknown>;
  const str = (k: string): string => {
    if (typeof a[k] !== "string") throw new Error(`${tool} needs a string "${k}".`);
    return a[k];
  };
  const before = async (caseId: string) => {
    const c = await sf.getCaseById(caseId);
    if (!c) throw new Error(`No case with Id ${caseId}. Pass the case Id from get_case, not the case number.`);
    return c;
  };
  switch (tool) {
    case "list_open_cases": {
      const cases = await sf.listOpenCases(typeof a.limit === "number" ? a.limit : 200);
      return cases.map((c) => ({ CaseNumber: c.CaseNumber, Subject: c.Subject, Status: c.Status, Priority: c.Priority, AccountId: c.AccountId, CreatedDate: c.CreatedDate }));
    }
    case "get_case":
      return (await sf.getCaseByNumber(str("case_number"))) ?? `No case ${str("case_number")}.`;
    case "get_account": {
      const acct = await sf.getAccount(str("account_id"));
      if (!acct) return `No account ${str("account_id")}.`;
      const cases = await sf.listCasesForAccount(acct.Id, 20);
      return { account: acct, cases: cases.map((c) => ({ CaseNumber: c.CaseNumber, Subject: c.Subject, Status: c.Status, Priority: c.Priority, CreatedDate: c.CreatedDate })) };
    }
    case "get_contact":
      return (await sf.getContact(str("contact_id"))) ?? `No contact ${str("contact_id")}.`;
    case "search_knowledge":
      return sf.searchKnowledge(str("query"), typeof a.limit === "number" ? a.limit : 3);
    case "add_case_comment": {
      const c = await before(str("case_id"));
      const isPublic = a.is_public !== false;
      const res = await sf.addCaseComment(c.Id, str("body"), isPublic);
      log("writes.jsonl", { at: new Date().toISOString(), caseNumber: c.CaseNumber, before: c, request: { kind: "comment", caseId: c.Id, body: str("body"), isPublic } });
      return { written: true, comment_id: res.id };
    }
    case "update_case": {
      const c = await before(str("case_id"));
      const fields = a.fields as Record<string, string>;
      if (!fields || typeof fields !== "object") throw new Error('update_case needs "fields".');
      await sf.updateCase(c.Id, fields);
      log("writes.jsonl", { at: new Date().toISOString(), caseNumber: c.CaseNumber, before: c, request: { kind: "update", caseId: c.Id, fields } });
      return { written: true };
    }
    case "close_case": {
      const c = await before(str("case_id"));
      const note = typeof a.note === "string" && a.note.length > 0 ? a.note : undefined;
      await sf.closeCase(c.Id, str("reason"), note);
      log("writes.jsonl", { at: new Date().toISOString(), caseNumber: c.CaseNumber, before: c, request: { kind: "close", caseId: c.Id, reason: str("reason"), ...(note ? { note } : {}) } });
      return { written: true };
    }
    case "record_triage":
      log("triage.jsonl", { at: new Date().toISOString(), caseNumber: str("case_number"), category: str("category"), escalate_to: str("escalate_to") });
      return { recorded: true };
  }
  return null;
}

main().then(
  (out) => console.log(typeof out === "string" ? out : JSON.stringify(out, null, 2)),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
