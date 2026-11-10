import type { Policy } from "../policy.js";
import { SalesforceError, type DescribeResult, type RestClient } from "./rest.js";

export type CheckResult = "pass" | "warn" | "fail" | "info";

export interface CheckRow {
  check: string;
  result: CheckResult;
  detail: string;
}

/** Fields CasePilot reads but never writes. If the integration user can edit them, the permission set is wider than it needs to be. */
const NEVER_WRITTEN = ["Subject", "Description", "OwnerId", "AccountId", "ContactId", "Origin"];

/**
 * The go-live check an admin runs before the first real case: logs in as the integration user and
 * compares what the org allows with what the policy file will ask for. It reads metadata only and
 * writes nothing. Every row says what to change in Setup when it fails.
 */
export async function checkOrg(sf: RestClient, policy: Policy): Promise<CheckRow[]> {
  const rows: CheckRow[] = [];
  const add = (check: string, result: CheckResult, detail: string) => rows.push({ check, result, detail });

  let caseDescribe: DescribeResult;
  try {
    caseDescribe = await sf.describe("Case");
    add("Log in as the integration user", "pass", "The client-credentials flow returned a session and the API answered.");
  } catch (err) {
    add("Log in as the integration user", "fail", err instanceof Error ? err.message : String(err));
    return rows;
  }

  const allowance = (left: number, max: number, source: string) =>
    add("Daily API allowance", left > 1000 ? "pass" : "warn", `${left} of ${max} requests left today${source}. One case run uses about 6 requests; one approval about 4.`);
  try {
    const l = await sf.limits();
    allowance(l.DailyApiRequests.Remaining, l.DailyApiRequests.Max, "");
  } catch (err) {
    // /limits needs View Setup and Configuration, which a least-privilege integration user should not have.
    // Every API response carries the same count in its Sforce-Limit-Info header, so read it from there.
    if (sf.apiUsage) allowance(sf.apiUsage.max - sf.apiUsage.used, sf.apiUsage.max, " (read from the usage header every response carries; /limits needs View Setup, which this user rightly lacks)");
    else add("Daily API allowance", "warn", `Could not read /limits: ${err instanceof Error ? err.message : String(err)}`);
  }

  const field = (name: string) => caseDescribe.fields.find((f) => f.name === name);
  for (const name of Object.keys(policy.update.allowed_fields)) {
    const f = field(name);
    if (!f) add(`Case.${name} exists`, "fail", `The org has no Case.${name} field, but policy/default.json allows writing it. Remove it from update.allowed_fields or add the field.`);
    else add(`Integration user can edit Case.${name}`, f.updateable ? "pass" : "fail", f.updateable ? "Field-level security allows it." : `Grant Edit on Case.${name} in the CasePilot permission set (Setup, Permission Sets, Object Settings, Cases).`);
  }
  const statusField = field("Status");
  const closedExists = statusField?.picklistValues.some((v) => v.value === "Closed" && v.active);
  add("Case.Status has Closed", closedExists ? "pass" : "fail", closedExists ? "Closing a case sets Status to Closed." : "CasePilot closes a case by setting Status to Closed; add the value or map it in src/salesforce/rest.ts.");

  for (const [name, values] of Object.entries(policy.update.allowed_fields)) {
    const f = field(name);
    if (!f || f.picklistValues.length === 0) continue;
    const have = new Set(f.picklistValues.filter((v) => v.active).map((v) => v.value));
    const missing = values.filter((v) => !have.has(v));
    if (missing.length === 0) add(`Case.${name} values`, "pass", `Every value the policy allows exists: ${values.join(", ")}.`);
    else if (f.restrictedPicklist) add(`Case.${name} values`, "fail", `Restricted picklist without ${missing.join(", ")}: those writes would be rejected by the org after a person approved them. Add the values in Setup, Object Manager, Case, Fields, ${name}, or remove them from policy/default.json.`);
    else add(`Case.${name} values`, "warn", `The org's list lacks ${missing.join(", ")}. The API will accept these values (the picklist is not restricted), but they show as inactive values in reports. Add them in Setup, Object Manager, Case, Fields, ${name}.`);
  }

  const wider = NEVER_WRITTEN.filter((n) => field(n)?.updateable);
  const fieldWide = wider.filter((n) => n !== "OwnerId");
  const advice: string[] = [];
  if (fieldWide.length) advice.push(`It can also edit ${fieldWide.join(", ")}. CasePilot never writes these; remove Edit on them from the permission set.`);
  // OwnerId is not under field-level security: a user can change a case's owner when Case sharing is
  // Public Read/Write/Transfer, or when it holds the Transfer Cases permission.
  if (wider.includes("OwnerId")) advice.push("It can also change a case's owner, which CasePilot never does. Field-level security does not control this: set Case to Public Read/Write in Setup, Sharing Settings (not Public Read/Write/Transfer), and make sure neither its profile nor its permission set grants Transfer Cases.");
  add("Least privilege on Case", wider.length ? "warn" : "pass", wider.length ? `The integration user is wider than it needs to be. ${advice.join(" ")}` : "The integration user can edit only the fields the policy needs.");
  if (caseDescribe.createable) add("Least privilege on Case create", "warn", "The integration user can create cases. CasePilot never does; remove Create on Case from the permission set.");

  try {
    const cc = await sf.describe("CaseComment");
    const body = cc.fields.find((f) => f.name === "CommentBody");
    add("Integration user can add case comments", cc.createable && body?.createable ? "pass" : "fail", cc.createable && body?.createable ? "Create on CaseComment is granted." : "Grant Create on Case Comments (it follows Edit on Case in most orgs).");
  } catch (err) {
    add("Integration user can add case comments", "fail", err instanceof Error ? err.message : String(err));
  }

  try {
    await sf.soql("SELECT Id FROM EmailMessage LIMIT 1");
    add("Integration user can read emails", "pass", "Customer emails on a case are part of what the agent reads.");
  } catch (err) {
    add("Integration user can read emails", "warn", `Reading EmailMessage failed (${err instanceof Error ? err.message : String(err)}). The agent will see comments only. Grant Read on Email Messages.`);
  }

  try {
    await sf.describe("Knowledge__kav");
    add("Knowledge articles", "info", "Lightning Knowledge is on; the agent searches the org's published articles.");
  } catch (err) {
    if (err instanceof SalesforceError && (err.status === 404 || err.codes.includes("INVALID_TYPE") || err.codes.includes("NOT_FOUND"))) add("Knowledge articles", "info", "Lightning Knowledge is off; the agent uses the local article file (fixtures/knowledge.json).");
    else add("Knowledge articles", "warn", err instanceof Error ? err.message : String(err));
  }
  return rows;
}

export function renderCheck(rows: CheckRow[]): string {
  const mark: Record<CheckResult, string> = { pass: "PASS", warn: "WARN", fail: "FAIL", info: "INFO" };
  return rows.map((r) => `${mark[r.result]}  ${r.check}\n      ${r.detail}`).join("\n");
}
