import type { Account, Case, Contact, HistoryItem, KnowledgeArticle } from "../types.js";
import { rankArticles, type SalesforceClient } from "./client.js";

const API_VERSION = "v62.0";

export interface RestClientConfig {
  /** https://login.salesforce.com, https://test.salesforce.com or the org's My Domain login URL. */
  loginUrl: string;
  /** Consumer key and secret of an External Client App with the client-credentials flow enabled. */
  clientId: string;
  clientSecret: string;
  /** Used instead of the client-credentials flow when both are set (for example from `sf org display`). */
  accessToken?: string;
  instanceUrl?: string;
  /** Knowledge articles come from the org when Lightning Knowledge is on; otherwise from this local list. */
  localKnowledge?: KnowledgeArticle[];
  fetchImpl?: typeof fetch;
  /** Retries for a read or a field update after a 503 or a row lock. Creates are never retried blindly. Default 2. */
  retries?: number;
  /** Milliseconds before the first retry; doubles each time. Default 250. */
  retryDelayMs?: number;
}

/** Reads the connection settings from the environment. Values are never logged or echoed. */
export function restConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RestClientConfig {
  const loginUrl = env.SF_LOGIN_URL ?? "https://login.salesforce.com";
  const clientId = env.SF_CLIENT_ID ?? "";
  const clientSecret = env.SF_CLIENT_SECRET ?? "";
  const accessToken = env.SF_ACCESS_TOKEN;
  const instanceUrl = env.SF_INSTANCE_URL;
  if (!(accessToken && instanceUrl) && !(clientId && clientSecret)) {
    throw new Error("Salesforce connection needs SF_CLIENT_ID and SF_CLIENT_SECRET (client-credentials flow), or SF_ACCESS_TOKEN and SF_INSTANCE_URL.");
  }
  const cfg: RestClientConfig = { loginUrl, clientId, clientSecret };
  if (accessToken) cfg.accessToken = accessToken;
  if (instanceUrl) cfg.instanceUrl = instanceUrl;
  return cfg;
}

interface SoqlResult<T> { totalSize: number; done: boolean; records: T[] }

/**
 * Salesforce over the REST API. Reads use SOQL; writes use the sObject endpoints. Custom fields that a
 * customer's org may not have (tier, account manager, billing status, contract end, fleet size) are read
 * from standard fields and from "Key: value" lines in the Account description, which is what `casepilot seed`
 * writes. An admin maps them to real fields by editing `accountFromRecord` below.
 */
export class RestClient implements SalesforceClient {
  readonly kind = "rest" as const;
  private token: string | undefined;
  private instance: string | undefined;
  private knowledgeOn: boolean | undefined;
  private readonly fetchImpl: typeof fetch;
  /** The org's daily API usage as of the last response (from the Sforce-Limit-Info header). */
  apiUsage: { used: number; max: number } | null = null;

  constructor(private readonly cfg: RestClientConfig) {
    this.fetchImpl = cfg.fetchImpl ?? fetch;
    if (cfg.accessToken && cfg.instanceUrl) {
      this.token = cfg.accessToken;
      this.instance = cfg.instanceUrl.replace(/\/$/, "");
    }
  }

  private async authenticate(): Promise<void> {
    if (this.token && this.instance) return;
    const body = new URLSearchParams({ grant_type: "client_credentials", client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret });
    const res = await this.fetchImpl(`${this.cfg.loginUrl.replace(/\/$/, "")}/services/oauth2/token`, { method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    if (!res.ok) throw new Error(`Salesforce login failed: HTTP ${res.status}`);
    const json = (await res.json()) as { access_token: string; instance_url: string };
    this.token = json.access_token;
    this.instance = json.instance_url.replace(/\/$/, "");
  }

  private async request<T>(method: string, path: string, body?: unknown, attempt = 0, reauthed = false): Promise<T> {
    await this.authenticate();
    const res = await this.fetchImpl(`${this.instance}${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", Accept: "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const limit = /api-usage=(\d+)\/(\d+)/.exec(res.headers?.get?.("Sforce-Limit-Info") ?? "");
    if (limit) this.apiUsage = { used: Number(limit[1]), max: Number(limit[2]) };
    if (res.status === 401 && !reauthed && !this.cfg.accessToken) {
      this.token = undefined;
      return this.request<T>(method, path, body, attempt, true);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!res.ok) {
      const err = new SalesforceError(method, path, res.status, text);
      // A read or a PATCH sets the same state however many times it lands, so it is safe to repeat after a
      // transient failure. A POST is not: a retried create can make a second comment.
      const idempotent = method === "GET" || method === "PATCH";
      const transient = res.status === 503 || err.codes.includes("UNABLE_TO_LOCK_ROW") || err.codes.includes("SERVER_UNAVAILABLE");
      const retries = this.cfg.retries ?? 2;
      if (idempotent && transient && attempt < retries) {
        await new Promise((r) => setTimeout(r, (this.cfg.retryDelayMs ?? 250) * 2 ** attempt));
        return this.request<T>(method, path, body, attempt + 1, reauthed);
      }
      throw err;
    }
    return text ? (JSON.parse(text) as T) : (undefined as T);
  }

  private async query<T>(soql: string): Promise<T[]> {
    const out: T[] = [];
    let page = await this.request<SoqlResult<T> & { nextRecordsUrl?: string }>("GET", `/services/data/${API_VERSION}/query?q=${encodeURIComponent(soql)}`);
    out.push(...page.records);
    while (!page.done && page.nextRecordsUrl) {
      page = await this.request<SoqlResult<T> & { nextRecordsUrl?: string }>("GET", page.nextRecordsUrl);
      out.push(...page.records);
    }
    return out;
  }

  private static readonly CASE_FIELDS = "Id, CaseNumber, AccountId, ContactId, Subject, Description, Status, Priority, Origin, Type, CreatedDate, IsClosed";

  private async hydrateCase(r: RawCase): Promise<Case> {
    const comments = await this.query<RawComment>(`SELECT Id, CommentBody, CreatedDate, CreatedBy.Name FROM CaseComment WHERE ParentId = '${esc(r.Id)}' ORDER BY CreatedDate`);
    const emails = await this.query<RawEmail>(`SELECT Id, FromName, TextBody, MessageDate FROM EmailMessage WHERE ParentId = '${esc(r.Id)}' ORDER BY MessageDate`);
    const history: HistoryItem[] = [
      ...comments.map((c) => historyFromComment(c)),
      ...emails.map((e) => ({ Kind: "email" as const, Author: e.FromName ?? "Unknown", Date: isoDate(e.MessageDate), Body: e.TextBody ?? "" })),
    ].sort((a, b) => a.Date.localeCompare(b.Date));
    return {
      Id: r.Id, CaseNumber: r.CaseNumber, AccountId: r.AccountId ?? "", ContactId: r.ContactId ?? null, Subject: r.Subject ?? "", Description: r.Description ?? "",
      Status: r.Status, Priority: r.Priority ?? "Medium", Origin: r.Origin ?? null, Type: r.Type ?? null, CreatedDate: isoDate(r.CreatedDate), IsClosed: r.IsClosed, History: history,
    };
  }

  async getCaseByNumber(caseNumber: string): Promise<Case | null> {
    const [r] = await this.query<RawCase>(`SELECT ${RestClient.CASE_FIELDS} FROM Case WHERE CaseNumber = '${esc(caseNumber)}' LIMIT 1`);
    return r ? this.hydrateCase(r) : null;
  }
  async getCaseById(id: string): Promise<Case | null> {
    const [r] = await this.query<RawCase>(`SELECT ${RestClient.CASE_FIELDS} FROM Case WHERE Id = '${esc(id)}' LIMIT 1`);
    return r ? this.hydrateCase(r) : null;
  }
  async listOpenCases(limit = 50): Promise<Case[]> {
    const rows = await this.query<RawCase>(`SELECT ${RestClient.CASE_FIELDS} FROM Case WHERE IsClosed = false ORDER BY CreatedDate LIMIT ${Math.min(limit, 200)}`);
    return rows.map((r) => this.caseWithoutHistory(r));
  }
  async listCasesForAccount(accountId: string, limit = 20): Promise<Case[]> {
    const rows = await this.query<RawCase>(`SELECT ${RestClient.CASE_FIELDS} FROM Case WHERE AccountId = '${esc(accountId)}' ORDER BY CreatedDate DESC LIMIT ${Math.min(limit, 200)}`);
    return rows.map((r) => this.caseWithoutHistory(r));
  }
  private caseWithoutHistory(r: RawCase): Case {
    return { Id: r.Id, CaseNumber: r.CaseNumber, AccountId: r.AccountId ?? "", ContactId: r.ContactId ?? null, Subject: r.Subject ?? "", Description: r.Description ?? "", Status: r.Status, Priority: r.Priority ?? "Medium", Origin: r.Origin ?? null, Type: r.Type ?? null, CreatedDate: isoDate(r.CreatedDate), IsClosed: r.IsClosed, History: [] };
  }

  async getAccount(id: string): Promise<Account | null> {
    const [r] = await this.query<RawAccount>(`SELECT Id, Name, Type, Industry, NumberOfEmployees, Description, Owner.Name FROM Account WHERE Id = '${esc(id)}' LIMIT 1`);
    return r ? accountFromRecord(r) : null;
  }
  async getContact(id: string): Promise<Contact | null> {
    // A least-privilege user can lack field access to Contact.AccountId; the case already names the account, so read without it.
    let r: RawContact | undefined;
    try {
      [r] = await this.query<RawContact>(`SELECT Id, AccountId, FirstName, LastName, Title, Email FROM Contact WHERE Id = '${esc(id)}' LIMIT 1`);
    } catch (err) {
      if (!/No such column 'AccountId'/.test(err instanceof Error ? err.message : String(err))) throw err;
      [r] = await this.query<RawContact>(`SELECT Id, FirstName, LastName, Title, Email FROM Contact WHERE Id = '${esc(id)}' LIMIT 1`);
    }
    return r ? { Id: r.Id, AccountId: r.AccountId ?? "", FirstName: r.FirstName ?? "", LastName: r.LastName ?? "", Title: r.Title ?? null, Email: r.Email ?? "" } : null;
  }

  async searchKnowledge(query: string, limit = 3): Promise<KnowledgeArticle[]> {
    if (this.knowledgeOn !== false) {
      try {
        const rows = await this.query<RawArticle>(`SELECT Id, ArticleNumber, Title, Summary FROM Knowledge__kav WHERE PublishStatus = 'Online' AND Language = 'en_US' LIMIT 200`);
        this.knowledgeOn = true;
        const articles: KnowledgeArticle[] = rows.map((r) => ({ Id: r.Id, ArticleNumber: r.ArticleNumber, Title: r.Title, Summary: r.Summary ?? "", Body: r.Summary ?? "", Tags: [] }));
        return rankArticles(articles, query, limit);
      } catch (err) {
        // Only "this org has no Knowledge object" switches to the local articles for good; a timeout or a
        // 503 must not silently change where answers come from for the rest of the process.
        if (!(err instanceof SalesforceError && err.codes.includes("INVALID_TYPE"))) throw err;
        this.knowledgeOn = false;
      }
    }
    return rankArticles(this.cfg.localKnowledge ?? [], query, limit);
  }

  async addCaseComment(caseId: string, body: string, isPublic: boolean): Promise<{ id: string }> {
    const res = await this.request<{ id: string }>("POST", `/services/data/${API_VERSION}/sobjects/CaseComment`, { ParentId: caseId, CommentBody: body, IsPublished: isPublic });
    return { id: res.id };
  }
  async updateCase(caseId: string, fields: Record<string, string>): Promise<void> {
    await this.request<void>("PATCH", `/services/data/${API_VERSION}/sobjects/Case/${caseId}`, fields);
  }
  /** The status change is the write that matters; the note is best effort, so a failed note never leaves the close half-reported. */
  async closeCase(caseId: string, reason: string, note?: string): Promise<void> {
    await this.request<void>("PATCH", `/services/data/${API_VERSION}/sobjects/Case/${caseId}`, { Status: "Closed" });
    try {
      await this.addCaseComment(caseId, `Closed: ${reason}.${note ? ` ${note}` : ""}`, false);
    } catch (err) {
      console.error(`Case ${caseId} closed, but the closing note could not be added: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Field metadata as the connected user sees it (createable and updateable reflect field-level security). Used by `casepilot check-org`. */
  async describe(sobject: string): Promise<DescribeResult> {
    return this.request<DescribeResult>("GET", `/services/data/${API_VERSION}/sobjects/${sobject}/describe`);
  }

  /** The org's daily API allowance. */
  async limits(): Promise<{ DailyApiRequests: { Max: number; Remaining: number } }> {
    return this.request("GET", `/services/data/${API_VERSION}/limits`);
  }

  /** Runs any SOQL query and returns every page. Used by the seed script and the org check. */
  async soql<T>(soql: string): Promise<T[]> {
    return this.query<T>(soql);
  }

  /** Used by `casepilot seed`. Creates one record and returns its id. */
  async create(sobject: string, fields: Record<string, unknown>): Promise<string> {
    const res = await this.request<{ id: string }>("POST", `/services/data/${API_VERSION}/sobjects/${sobject}`, fields);
    return res.id;
  }
}

interface RawCase { Id: string; CaseNumber: string; AccountId: string | null; ContactId: string | null; Subject: string | null; Description: string | null; Status: string; Priority: string | null; Origin: string | null; Type: string | null; CreatedDate: string; IsClosed: boolean }
interface RawComment { Id: string; CommentBody: string | null; CreatedDate: string; CreatedBy: { Name: string } | null }
interface RawEmail { Id: string; FromName: string | null; TextBody: string | null; MessageDate: string }
interface RawAccount { Id: string; Name: string; Type: string | null; Industry: string | null; NumberOfEmployees: number | null; Description: string | null; Owner: { Name: string } | null }
interface RawContact { Id: string; AccountId: string | null; FirstName: string | null; LastName: string | null; Title: string | null; Email: string | null }
interface RawArticle { Id: string; ArticleNumber: string; Title: string; Summary: string | null }

/** Maps an org's Account record onto CasePilot's Account. Edit this for a customer org with real custom fields. */
export function accountFromRecord(r: RawAccount): Account {
  const notes = parseNotes(r.Description ?? "");
  const fleet = notes["fleet size"];
  return {
    Id: r.Id, Name: r.Name, Tier__c: notes["tier"] ?? r.Type ?? "Unknown", Industry: r.Industry, NumberOfEmployees: r.NumberOfEmployees,
    Fleet_Size__c: fleet ? Number(fleet) : null, Account_Manager__c: notes["account manager"] ?? r.Owner?.Name ?? null,
    Billing_Status__c: notes["billing status"] ?? null, Contract_End__c: notes["contract end"] ?? null,
  };
}

/** "Account manager: Dana Whitfield\nBilling status: Current" -> { "account manager": "Dana Whitfield", ... } */
export function parseNotes(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n|;/)) {
    const m = /^\s*([A-Za-z ]+?)\s*:\s*(.+?)\s*$/.exec(line);
    if (m && m[1] && m[2]) out[m[1].toLowerCase()] = m[2];
  }
  return out;
}

/** Account description text that `casepilot seed` writes so accountFromRecord can read the fixture fields back. */
export function notesForAccount(a: Account): string {
  return [`Tier: ${a.Tier__c}`, `Account manager: ${a.Account_Manager__c ?? ""}`, `Billing status: ${a.Billing_Status__c ?? ""}`, `Contract end: ${a.Contract_End__c ?? ""}`, `Fleet size: ${a.Fleet_Size__c ?? ""}`].join("\n");
}

export interface DescribeResult {
  name: string;
  createable: boolean;
  updateable: boolean;
  fields: Array<{ name: string; type: string; createable: boolean; updateable: boolean; restrictedPicklist: boolean; picklistValues: Array<{ value: string; active: boolean }> }>;
}

/** A failed REST call, with Salesforce's error codes parsed out. The message never carries the token. */
export class SalesforceError extends Error {
  readonly codes: string[];
  /** Field names Salesforce blamed, when it said. */
  readonly fields: string[];
  constructor(readonly method: string, readonly path: string, readonly status: number, body: string) {
    super(`Salesforce ${method} ${path.split("?")[0]} failed: HTTP ${status} ${summarizeError(body)}`);
    const errs = parseErrors(body);
    this.codes = errs.map((e) => e.errorCode ?? "").filter(Boolean);
    this.fields = errs.flatMap((e) => e.fields ?? []);
  }
}

function parseErrors(text: string): Array<{ errorCode?: string; fields?: string[] }> {
  try {
    const arr = JSON.parse(text) as Array<{ errorCode?: string; fields?: string[] }>;
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/** Salesforce returns "2026-11-02T07:32:00.000+0000"; the rest of CasePilot compares ISO strings ending in Z. */
export function isoDate(v: string): string {
  if (!/[+-]\d{2}:?\d{2}$/.test(v)) return v;
  const t = Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(t) ? v : new Date(t).toISOString();
}

/**
 * Comments the seed script writes carry their original kind, author and time in a prefix, because
 * CreatedDate and CreatedBy cannot be set through the API. Reads put them back, so the agent and the
 * policy see the same history in a seeded org as in the fixtures. Any other comment is read as is.
 */
export function historyFromComment(c: { CommentBody: string | null; CreatedDate: string; CreatedBy: { Name: string } | null }): HistoryItem {
  const body = c.CommentBody ?? "";
  const m = /^\[(comment|email) from (.+?) at (\d{4}-\d{2}-\d{2}T[^\]]+)\] ([\s\S]*)$/.exec(body);
  if (m) return { Kind: m[1] as "comment" | "email", Author: m[2]!, Date: isoDate(m[3]!), Body: m[4]! };
  return { Kind: "comment", Author: c.CreatedBy?.Name ?? "Unknown", Date: isoDate(c.CreatedDate), Body: body };
}

/** The prefix `historyFromComment` reads back. */
export function seededCommentBody(h: HistoryItem): string {
  return `[${h.Kind} from ${h.Author} at ${h.Date}] ${h.Body}`;
}

function esc(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function summarizeError(text: string): string {
  try {
    const arr = JSON.parse(text) as Array<{ errorCode?: string; message?: string }>;
    return arr.map((e) => `${e.errorCode ?? ""}: ${e.message ?? ""}`).join("; ").slice(0, 300);
  } catch {
    return text.slice(0, 300);
  }
}
