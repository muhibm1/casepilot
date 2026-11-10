import { randomBytes } from "node:crypto";
import type { KnowledgeArticle } from "../../types.js";
import { compare, evaluate, ID_TOKEN, parseSoql, SoqlError, type Query } from "./soql.js";
import { SAMPLE_ACCOUNTS, SAMPLE_CASES } from "./sample-data.js";

/**
 * The state and rules of a mock Salesforce org. `server.ts` puts HTTP in front of it.
 *
 * What it models, because each one changes how a client must behave against a real org:
 * - 18-character ids with the real key prefixes and checksum, accepted in 15- or 18-character form.
 * - Field metadata per object: createable, updateable, required, length, picklists, references.
 *   Writes are checked against it and fail with Salesforce's own error codes and messages.
 * - Field-level security per user. The integration user gets the least-privilege permission set
 *   from docs/admin-guide.md; the admin user (the person who runs `casepilot seed`) can write everything.
 * - System fields: CaseNumber is an auto-number, IsClosed follows Status, CreatedDate is set by the
 *   org and cannot be written unless "Set Audit Fields upon Record Creation" is on.
 * - A Developer Edition org ships with sample accounts and cases, so seeded case numbers do not start
 *   where the fixtures start. Off with { sampleData: false }.
 * - Lightning Knowledge is off by default, as in a new org: Knowledge__kav does not exist.
 * - A daily API request allowance, reported on every response, enforced when spent.
 */

export const API_VERSION = "v62.0";

type FieldType = "id" | "string" | "textarea" | "picklist" | "boolean" | "int" | "datetime" | "reference" | "email";

export interface FieldDef {
  name: string;
  type: FieldType;
  length?: number;
  createable: boolean;
  updateable: boolean;
  /** Required on create (Salesforce's nillable=false plus createable, without a default). */
  required?: boolean;
  picklist?: string[];
  restricted?: boolean;
  defaultValue?: string | boolean;
  referenceTo?: string[];
  relationshipName?: string;
  /** System field the org fills in; never writable by the API (except audit fields when enabled). */
  system?: boolean;
  audit?: boolean;
}

export interface ObjectDef {
  name: string;
  prefix: string;
  fields: FieldDef[];
}

const sys = (name: string, type: FieldType, extra: Partial<FieldDef> = {}): FieldDef => ({ name, type, createable: false, updateable: false, system: true, ...extra });
const str = (name: string, length: number, extra: Partial<FieldDef> = {}): FieldDef => ({ name, type: "string", length, createable: true, updateable: true, ...extra });
const ref = (name: string, to: string, relationshipName: string, extra: Partial<FieldDef> = {}): FieldDef => ({ name, type: "reference", referenceTo: [to], relationshipName, createable: true, updateable: true, ...extra });
const pick = (name: string, values: string[], extra: Partial<FieldDef> = {}): FieldDef => ({ name, type: "picklist", picklist: values, createable: true, updateable: true, length: 255, ...extra });
const audit = (): FieldDef[] => [
  sys("CreatedDate", "datetime", { audit: true }),
  ref("CreatedById", "User", "CreatedBy", { createable: false, updateable: false, system: true, audit: true }),
  sys("LastModifiedDate", "datetime"),
];

/** Standard objects as a new Developer Edition org has them, trimmed to the fields CasePilot reads or writes. */
export const SCHEMA: Record<string, ObjectDef> = {
  User: { name: "User", prefix: "005", fields: [sys("Id", "id"), str("Name", 121, { createable: false, updateable: false })] },
  Account: {
    name: "Account", prefix: "001",
    fields: [sys("Id", "id"), str("Name", 255, { required: true }), pick("Type", ["Prospect", "Customer - Direct", "Customer - Channel", "Channel Partner / Reseller", "Installation Partner", "Technology Partner", "Other"]),
      pick("Industry", ["Agriculture", "Apparel", "Banking", "Biotechnology", "Chemicals", "Communications", "Construction", "Consulting", "Education", "Electronics", "Energy", "Engineering", "Entertainment", "Environmental", "Finance", "Food & Beverage", "Government", "Healthcare", "Hospitality", "Insurance", "Machinery", "Manufacturing", "Media", "Not For Profit", "Recreation", "Retail", "Shipping", "Technology", "Telecommunications", "Transportation", "Utilities", "Other"]),
      { name: "NumberOfEmployees", type: "int", createable: true, updateable: true }, { name: "Description", type: "textarea", length: 32000, createable: true, updateable: true },
      ref("OwnerId", "User", "Owner"), ...audit()],
  },
  Contact: {
    name: "Contact", prefix: "003",
    fields: [sys("Id", "id"), ref("AccountId", "Account", "Account"), str("FirstName", 40), str("LastName", 80, { required: true }), str("Title", 128), { name: "Email", type: "email", length: 80, createable: true, updateable: true }, ...audit()],
  },
  Case: {
    name: "Case", prefix: "500",
    fields: [sys("Id", "id"), sys("CaseNumber", "string", { length: 30 }), ref("AccountId", "Account", "Account"), ref("ContactId", "Contact", "Contact"),
      str("Subject", 255), { name: "Description", type: "textarea", length: 32000, createable: true, updateable: true },
      pick("Status", ["New", "Working", "Escalated", "Closed"], { defaultValue: "New" }), pick("Priority", ["High", "Medium", "Low"], { defaultValue: "Medium" }),
      pick("Origin", ["Phone", "Email", "Web"]), pick("Type", ["Mechanical", "Electrical", "Electronic", "Structural", "Other"]), pick("Reason", ["Installation", "Equipment Complexity", "Performance", "Breakdown", "Equipment Design", "Feedback", "Other"]),
      sys("IsClosed", "boolean"), sys("ClosedDate", "datetime"), ref("OwnerId", "User", "Owner"), ...audit()],
  },
  CaseComment: {
    name: "CaseComment", prefix: "00a",
    fields: [sys("Id", "id"), ref("ParentId", "Case", "Parent", { required: true, updateable: false }), { name: "CommentBody", type: "textarea", length: 4000, createable: true, updateable: true },
      { name: "IsPublished", type: "boolean", createable: true, updateable: true, defaultValue: false }, ...audit()],
  },
  EmailMessage: {
    name: "EmailMessage", prefix: "02s",
    fields: [sys("Id", "id"), ref("ParentId", "Case", "Parent", { updateable: false }), str("FromName", 1000), { name: "FromAddress", type: "email", length: 1000, createable: true, updateable: false },
      str("Subject", 3000), { name: "TextBody", type: "textarea", length: 32000, createable: true, updateable: false }, { name: "MessageDate", type: "datetime", createable: true, updateable: false },
      { name: "Incoming", type: "boolean", createable: true, updateable: false, defaultValue: false }, pick("Status", ["0", "1", "2", "3", "4", "5"], { defaultValue: "0", restricted: true }), ...audit()],
  },
  Knowledge__kav: {
    name: "Knowledge__kav", prefix: "ka0",
    fields: [sys("Id", "id"), sys("ArticleNumber", "string"), str("Title", 255, { required: true }), str("Summary", 1000), str("UrlName", 255), sys("PublishStatus", "picklist"), pick("Language", ["en_US"]), ...audit()],
  },
};

/** What the integration user may write: the least-privilege permission set in docs/admin-guide.md. */
export const INTEGRATION_PERMISSIONS: Record<string, { create: boolean; edit: boolean; editableFields: string[] }> = {
  Case: { create: false, edit: true, editableFields: ["Status", "Priority", "Type"] },
  CaseComment: { create: true, edit: false, editableFields: ["ParentId", "CommentBody", "IsPublished"] },
};

export type Rec = Record<string, unknown>;

export interface SfError { errorCode: string; message: string; fields?: string[] }
export interface MockResponse { status: number; body?: unknown; headers?: Record<string, string> }

export interface MockOrgOptions {
  clientId?: string;
  clientSecret?: string;
  /** Ship the sample accounts and cases a new Developer Edition org has. Default true. */
  sampleData?: boolean;
  /** Turn on Lightning Knowledge and load these articles as Knowledge__kav. */
  knowledge?: KnowledgeArticle[];
  /** Case.Priority, Case.Type and the rest refuse values outside their list. Default false, as in a new org. */
  restrictedPicklists?: boolean;
  /** "Set Audit Fields upon Record Creation" (CreatedDate on insert). Default false. */
  auditFields?: boolean;
  /** Records per query page before nextRecordsUrl. Salesforce's default is 2000. */
  queryBatchSize?: number;
  /** Daily API request allowance. A Developer Edition org has 15,000. */
  dailyApiLimit?: number;
  /** Seconds until an access token stops working. Default 7200, the org's session timeout. */
  tokenTtlSeconds?: number;
  /** /limits answers the integration user. Default true. A real org refuses it (API_DISABLED_FOR_ORG) to a user without View Setup. */
  limitsForIntegration?: boolean;
  /** Case sharing is Public Read/Write/Transfer, so any user who can edit a case can also change its owner. Default false. */
  caseTransfer?: boolean;
  now?: () => Date;
}

interface Session { userId: string; expires: number }

const CHECK = "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** The 3-character suffix Salesforce appends to a 15-character id to make it case-insensitive. */
export function id18(id15: string): string {
  let suffix = "";
  for (let i = 0; i < 3; i++) {
    let flags = 0;
    for (let j = 0; j < 5; j++) {
      const c = id15[i * 5 + j]!;
      if (c >= "A" && c <= "Z") flags += 1 << j;
    }
    suffix += CHECK[flags];
  }
  return id15 + suffix;
}

export function isIdShape(v: string): boolean {
  return /^[a-zA-Z0-9]{15}$/.test(v) || (/^[a-zA-Z0-9]{18}$/.test(v) && id18(v.slice(0, 15)) === v);
}

export function idToken(v: string): string {
  return ID_TOKEN + v.slice(0, 15);
}

export function sfDate(d: Date): string {
  return d.toISOString().replace("Z", "+0000");
}

export class MockOrg {
  readonly opts: Required<Omit<MockOrgOptions, "knowledge">> & { knowledge: KnowledgeArticle[] | null };
  private readonly records = new Map<string, Map<string, Rec>>();
  private readonly sessions = new Map<string, Session>();
  private readonly cursors = new Map<string, { object: string; rows: Rec[]; fields: string[]; offset: number }>();
  private counter = 0;
  private caseNumber = 1000;
  private articleNumber = 1000;
  apiUsed = 0;
  readonly adminUserId: string;
  readonly integrationUserId: string;
  /** Every API request, for tests and the eval: method, path, user, status. Bodies are kept for writes. */
  readonly log: Array<{ at: string; method: string; path: string; user: string | null; status: number; body?: unknown }> = [];

  constructor(options: MockOrgOptions = {}) {
    this.opts = {
      clientId: options.clientId ?? "mock-client-id",
      clientSecret: options.clientSecret ?? "mock-client-secret",
      sampleData: options.sampleData ?? true,
      knowledge: options.knowledge ?? null,
      restrictedPicklists: options.restrictedPicklists ?? false,
      auditFields: options.auditFields ?? false,
      queryBatchSize: options.queryBatchSize ?? 2000,
      dailyApiLimit: options.dailyApiLimit ?? 15000,
      tokenTtlSeconds: options.tokenTtlSeconds ?? 7200,
      limitsForIntegration: options.limitsForIntegration ?? true,
      caseTransfer: options.caseTransfer ?? false,
      now: options.now ?? (() => new Date()),
    };
    for (const name of Object.keys(SCHEMA)) this.records.set(name, new Map());
    this.adminUserId = this.insertRaw("User", { Name: "Org Admin" });
    this.integrationUserId = this.insertRaw("User", { Name: "CasePilot Integration" });
    if (this.opts.sampleData) this.loadSampleData();
    if (this.opts.knowledge) {
      for (const a of this.opts.knowledge) this.insertRaw("Knowledge__kav", { Title: a.Title, Summary: a.Summary, UrlName: a.ArticleNumber.toLowerCase(), PublishStatus: "Online", Language: "en_US", ArticleNumber: `0000${++this.articleNumber}` });
    }
  }

  /** Issues an admin session directly, the way `sf org display` hands an admin a token. */
  adminToken(): string {
    return this.newSession(this.adminUserId);
  }

  /** Ends every session, as when an admin revokes the app or the org's session timeout passes. */
  expireAllSessions(): void {
    this.sessions.clear();
  }

  private newSession(userId: string): string {
    const token = `00DMK0000000001!${randomBytes(24).toString("base64url")}`;
    this.sessions.set(token, { userId, expires: this.opts.now().getTime() + this.opts.tokenTtlSeconds * 1000 });
    return token;
  }

  private nextId(object: string): string {
    const def = SCHEMA[object]!;
    let n = ++this.counter;
    let body = "";
    while (n > 0) { body = B62[n % 62] + body; n = Math.floor(n / 62); }
    return id18(`${def.prefix}MK${body.padStart(10, "0")}`);
  }

  /** Inserts without permission or validation checks; used for org-provided data (users, sample data, knowledge). */
  private insertRaw(object: string, fields: Rec, userId?: string): string {
    const id = this.nextId(object);
    const now = sfDate(this.opts.now());
    const rec: Rec = { Id: id, CreatedDate: now, LastModifiedDate: now, CreatedById: userId ?? this.adminUserId, ...fields };
    if (object === "Case") {
      rec.CaseNumber ??= String(this.caseNumber++).padStart(8, "0");
      rec.Status ??= "New";
      rec.Priority ??= "Medium";
      rec.IsClosed = rec.Status === "Closed";
      rec.ClosedDate = rec.IsClosed ? now : null;
      rec.OwnerId ??= this.adminUserId;
    }
    if (object === "Account") rec.OwnerId ??= this.adminUserId;
    this.records.get(object)!.set(id.slice(0, 15), rec);
    return id;
  }

  private loadSampleData(): void {
    const accounts = SAMPLE_ACCOUNTS.map((a) => this.insertRaw("Account", { ...a }));
    SAMPLE_CASES.forEach((c, i) => this.insertRaw("Case", { ...c, AccountId: accounts[i % accounts.length] }));
  }

  get(object: string, id: string): Rec | undefined {
    return this.records.get(object)?.get(id.slice(0, 15));
  }

  all(object: string): Rec[] {
    return [...(this.records.get(object)?.values() ?? [])];
  }

  /** Finds the object an id belongs to by its key prefix. */
  objectForId(id: string): string | undefined {
    return Object.values(SCHEMA).find((d) => d.prefix === id.slice(0, 3))?.name;
  }

  // ----- HTTP-level operations. Each returns what Salesforce would send back. -----

  token(form: URLSearchParams): MockResponse {
    const grant = form.get("grant_type");
    if (grant !== "client_credentials") return { status: 400, body: { error: "unsupported_grant_type", error_description: "grant type not supported" } };
    if (form.get("client_id") !== this.opts.clientId || form.get("client_secret") !== this.opts.clientSecret) {
      return { status: 400, body: { error: "invalid_client", error_description: "invalid client credentials" } };
    }
    return {
      status: 200,
      body: { access_token: this.newSession(this.integrationUserId), instance_url: "", id: `https://login.salesforce.com/id/00DMK0000000001/${this.integrationUserId}`, token_type: "Bearer", issued_at: String(this.opts.now().getTime()), signature: randomBytes(32).toString("base64"), scope: "api" },
    };
  }

  /** Resolves a bearer token to a user, or the 401 Salesforce sends. */
  authorize(header: string | undefined): { userId: string } | MockResponse {
    const token = header?.replace(/^Bearer\s+/i, "");
    const s = token ? this.sessions.get(token) : undefined;
    if (!s || s.expires < this.opts.now().getTime()) {
      if (token) this.sessions.delete(token);
      return { status: 401, body: [{ message: "Session expired or invalid", errorCode: "INVALID_SESSION_ID" }] };
    }
    return { userId: s.userId };
  }

  /** Counts one request against the daily allowance; returns the 403 when it is spent. */
  meter(): MockResponse | null {
    if (this.apiUsed >= this.opts.dailyApiLimit) {
      return { status: 403, body: [{ message: `TotalRequests Limit exceeded.`, errorCode: "REQUEST_LIMIT_EXCEEDED" }] };
    }
    this.apiUsed++;
    return null;
  }

  limitHeader(): Record<string, string> {
    return { "Sforce-Limit-Info": `api-usage=${this.apiUsed}/${this.opts.dailyApiLimit}` };
  }

  limits(userId: string): MockResponse {
    if (userId !== this.adminUserId && !this.opts.limitsForIntegration) {
      return { status: 403, body: [{ errorCode: "API_DISABLED_FOR_ORG", message: "limits resource is not enabled" }] };
    }
    return { status: 200, body: { DailyApiRequests: { Max: this.opts.dailyApiLimit, Remaining: this.opts.dailyApiLimit - this.apiUsed } } };
  }

  private def(object: string): ObjectDef | null {
    const key = Object.keys(SCHEMA).find((k) => k.toLowerCase() === object.toLowerCase());
    if (!key) return null;
    if (key === "Knowledge__kav" && !this.opts.knowledge) return null;
    return SCHEMA[key]!;
  }

  private field(def: ObjectDef, name: string): FieldDef | undefined {
    return def.fields.find((f) => f.name.toLowerCase() === name.toLowerCase());
  }

  private notSupported(object: string): MockResponse {
    void object;
    return { status: 404, body: [{ errorCode: "NOT_FOUND", message: "The requested resource does not exist" }] };
  }

  /** Field-level security as the describe call and writes see it. */
  private canWrite(userId: string, object: string, field: FieldDef, op: "create" | "edit"): boolean {
    if (field.system) return op === "create" && field.audit === true && this.opts.auditFields && userId === this.adminUserId;
    if (op === "create" ? !field.createable : !field.updateable) return false;
    if (userId === this.adminUserId) return true;
    const perm = INTEGRATION_PERMISSIONS[object];
    if (!perm || !(op === "create" ? perm.create : perm.edit)) return false;
    if (object === "Case" && field.name === "OwnerId" && op === "edit" && this.opts.caseTransfer) return true;
    return perm.editableFields.includes(field.name);
  }

  private canRead(userId: string, object: string): boolean {
    if (userId === this.adminUserId) return true;
    return ["Case", "CaseComment", "EmailMessage", "Account", "Contact", "User", "Knowledge__kav"].includes(object);
  }

  describe(userId: string, object: string): MockResponse {
    const def = this.def(object);
    if (!def) return this.notSupported(object);
    return {
      status: 200,
      body: {
        name: def.name, keyPrefix: def.prefix, createable: this.objectAllowed(userId, def.name, "create"), updateable: this.objectAllowed(userId, def.name, "edit"), deletable: userId === this.adminUserId,
        fields: def.fields.map((f) => ({
          name: f.name, type: f.type, length: f.length ?? 0, nillable: !f.required, createable: this.canWrite(userId, def.name, f, "create"), updateable: this.canWrite(userId, def.name, f, "edit"),
          defaultValue: f.defaultValue ?? null, referenceTo: f.referenceTo ?? [], relationshipName: f.relationshipName ?? null,
          restrictedPicklist: f.type === "picklist" ? (f.restricted ?? this.opts.restrictedPicklists) : false,
          picklistValues: (f.picklist ?? []).map((v) => ({ value: v, label: v, active: true, defaultValue: v === f.defaultValue })),
        })),
      },
    };
  }

  private objectAllowed(userId: string, object: string, op: "create" | "edit"): boolean {
    if (userId === this.adminUserId) return object !== "User" && object !== "Knowledge__kav";
    const perm = INTEGRATION_PERMISSIONS[object];
    return !!perm && (op === "create" ? perm.create : perm.edit);
  }

  query(userId: string, soql: string): MockResponse {
    let q: Query;
    try {
      q = parseSoql(soql);
    } catch (err) {
      const e = err as SoqlError;
      return { status: 400, body: [{ errorCode: e.code ?? "MALFORMED_QUERY", message: e.message }] };
    }
    const def = this.def(q.object);
    if (!def) {
      return { status: 400, body: [{ errorCode: "INVALID_TYPE", message: `\n${soql.slice(0, 80)}\n^\nERROR at Row:1:Column:1\nsObject type '${q.object}' is not supported. If you are attempting to use a custom object, be sure to append the '__c' after the entity name. Please reference your WSDL or the describe call for the appropriate names.` }] };
    }
    if (!this.canRead(userId, def.name)) return { status: 400, body: [{ errorCode: "INSUFFICIENT_ACCESS", message: `insufficient access rights on object id` }] };
    const paths = [...q.fields, ...q.orderBy.map((o) => o.field)];
    const walk = (e: Query["where"]): void => {
      if (!e) return;
      if (e.op === "cmp" || e.op === "in") paths.push(e.field);
      else if (e.op === "not") walk(e.expr);
      else { walk(e.left); walk(e.right); }
    };
    walk(q.where);
    for (const p of paths) {
      const bad = this.checkPath(def, p);
      if (bad) return { status: 400, body: [{ errorCode: "INVALID_FIELD", message: `\n${bad} on entity '${def.name}'. If you are attempting to use a custom field, be sure to append the '__c' after the custom field name. Please reference your WSDL or the describe call for the appropriate names.` }] };
    }
    if (q.where) {
      const idCheck = this.checkIdLiterals(def, q.where);
      if (idCheck) return idCheck;
    }
    const get = (r: Rec, path: string) => this.resolve(def, r, path);
    let rows = this.all(def.name).filter((r) => (q.where ? evaluate(q.where, r, get) : true));
    if (q.orderBy.length) {
      rows.sort((a, b) => {
        for (const o of q.orderBy) {
          const va = get(a, o.field);
          const vb = get(b, o.field);
          const an = va === null || va === undefined;
          const bn = vb === null || vb === undefined;
          if (an || bn) { if (an && bn) continue; return (an ? 1 : -1) * (o.nullsLast ? 1 : -1); }
          const c = compare(va, vb);
          if (c !== 0) return o.desc ? -c : c;
        }
        return 0;
      });
    }
    const totalSize = q.limit === null ? Math.max(0, rows.length - (q.offset ?? 0)) : Math.min(q.limit, Math.max(0, rows.length - (q.offset ?? 0)));
    rows = rows.slice(q.offset ?? 0, (q.offset ?? 0) + totalSize);
    return this.page(def.name, rows, q.fields, 0, totalSize);
  }

  queryMore(cursorPath: string): MockResponse {
    const m = /^(01g[A-Za-z0-9]+)-(\d+)$/.exec(cursorPath);
    const cur = m ? this.cursors.get(m[1]!) : undefined;
    if (!m || !cur || Number(m[2]) !== cur.offset) return { status: 400, body: [{ errorCode: "INVALID_QUERY_LOCATOR", message: "invalid query locator" }] };
    return this.page(cur.object, cur.rows, cur.fields, cur.offset, cur.rows.length, m[1]);
  }

  private page(object: string, rows: Rec[], fields: string[], offset: number, totalSize: number, locator?: string): MockResponse {
    const def = SCHEMA[object]!;
    const batch = rows.slice(offset, offset + this.opts.queryBatchSize);
    const records = batch.map((r) => this.shape(def, r, fields));
    const next = offset + batch.length;
    const body: Rec = { totalSize, done: next >= rows.length, records };
    if (next < rows.length) {
      const loc = locator ?? `01gMK${randomBytes(6).toString("hex")}`;
      this.cursors.set(loc, { object, rows, fields, offset: next });
      body.nextRecordsUrl = `/services/data/${API_VERSION}/query/${loc}-${next}`;
    }
    return { status: 200, body };
  }

  /** Builds a record the way the REST API returns it: attributes, then the selected fields, relationships as nested objects. */
  private shape(def: ObjectDef, r: Rec, fields: string[]): Rec {
    const out: Rec = { attributes: { type: def.name, url: `/services/data/${API_VERSION}/sobjects/${def.name}/${r.Id as string}` } };
    for (const path of fields) {
      const parts = path.split(".");
      if (parts.length === 1) {
        const f = this.field(def, path)!;
        out[f.name] = r[f.name] ?? null;
        continue;
      }
      const relField = def.fields.find((f) => f.relationshipName?.toLowerCase() === parts[0]!.toLowerCase())!;
      const target = r[relField.name] as string | null | undefined;
      const targetDef = SCHEMA[relField.referenceTo![0]!]!;
      const targetRec = target ? this.get(targetDef.name, target) : undefined;
      if (!targetRec) { out[relField.relationshipName!] = null; continue; }
      const existing = (out[relField.relationshipName!] as Rec | undefined) ?? { attributes: { type: targetDef.name, url: `/services/data/${API_VERSION}/sobjects/${targetDef.name}/${targetRec.Id as string}` } };
      const leaf = this.field(targetDef, parts[1]!)!;
      existing[leaf.name] = targetRec[leaf.name] ?? null;
      out[relField.relationshipName!] = existing;
    }
    return out;
  }

  private checkPath(def: ObjectDef, path: string): string | null {
    const parts = path.split(".");
    if (parts.length === 1) return this.field(def, path) ? null : `No such column '${path}'`;
    if (parts.length > 2) return `Didn't understand relationship '${parts.slice(0, -1).join(".")}' in field path`;
    const rel = def.fields.find((f) => f.relationshipName?.toLowerCase() === parts[0]!.toLowerCase());
    if (!rel) return `Didn't understand relationship '${parts[0]}' in field path`;
    const target = SCHEMA[rel.referenceTo![0]!]!;
    return this.field(target, parts[1]!) ? null : `No such column '${parts[1]}' on entity '${target.name}'`;
  }

  private checkIdLiterals(def: ObjectDef, e: NonNullable<Query["where"]>): MockResponse | null {
    if (e.op === "not") return this.checkIdLiterals(def, e.expr);
    if (e.op !== "cmp" && e.op !== "in") return this.checkIdLiterals(def, e.left) ?? this.checkIdLiterals(def, e.right);
    const f = e.field.includes(".") ? undefined : this.field(def, e.field);
    if (!f || (f.type !== "id" && f.type !== "reference")) return null;
    const values = e.op === "in" ? e.values : [e.value];
    for (const v of values) {
      if (typeof v === "string" && !isIdShape(v)) return { status: 400, body: [{ errorCode: "INVALID_QUERY_FILTER_OPERATOR", message: `\ninvalid ID field: ${v}` }] };
    }
    // Ids compare case-sensitively on their 15-character form, unlike other strings in SOQL.
    if (e.op === "in") e.values = e.values.map((v) => (typeof v === "string" ? idToken(v) : v));
    else if (typeof e.value === "string") e.value = idToken(e.value);
    return null;
  }

  private resolve(def: ObjectDef, r: Rec, path: string): unknown {
    const parts = path.split(".");
    if (parts.length === 1) {
      const f = this.field(def, path)!;
      const v = r[f.name] ?? null;
      return (f.type === "id" || f.type === "reference") && typeof v === "string" ? idToken(v) : v;
    }
    const rel = def.fields.find((f) => f.relationshipName?.toLowerCase() === parts[0]!.toLowerCase())!;
    const target = r[rel.name] as string | null;
    const t = target ? this.get(rel.referenceTo![0]!, target) : undefined;
    if (!t) return null;
    const leaf = this.field(SCHEMA[rel.referenceTo![0]!]!, parts[1]!)!;
    return t[leaf.name] ?? null;
  }

  create(userId: string, object: string, body: unknown): MockResponse {
    const def = this.def(object);
    if (!def || def.name === "User" || def.name === "Knowledge__kav") return def ? { status: 400, body: [{ errorCode: "INSUFFICIENT_ACCESS_OR_READONLY", message: "insufficient access rights on object id" }] } : this.notSupported(object);
    if (!this.objectAllowed(userId, def.name, "create")) return { status: 400, body: [{ errorCode: "INSUFFICIENT_ACCESS_OR_READONLY", message: `insufficient access rights on object id` }] };
    const fields = this.validate(userId, def, body, "create");
    if ("status" in fields) return fields as MockResponse;
    const missing = def.fields.filter((f) => f.required && (fields[f.name] === undefined || fields[f.name] === null || fields[f.name] === ""));
    if (missing.length) return { status: 400, body: [{ errorCode: "REQUIRED_FIELD_MISSING", message: `Required fields are missing: [${missing.map((f) => f.name).join(", ")}]`, fields: missing.map((f) => f.name) }] };
    for (const f of def.fields) if (fields[f.name] === undefined && f.defaultValue !== undefined) fields[f.name] = f.defaultValue;
    const id = this.insertRaw(def.name, fields, userId);
    return { status: 201, body: { id, success: true, errors: [] } };
  }

  update(userId: string, object: string, id: string, body: unknown): MockResponse {
    const def = this.def(object);
    if (!def) return this.notSupported(object);
    if (!isIdShape(id)) return { status: 400, body: [{ errorCode: "MALFORMED_ID", message: `${def.name} ID: id value of incorrect type: ${id}` }] };
    const rec = this.get(def.name, id);
    if (!rec || id.slice(0, 3) !== def.prefix) return { status: 404, body: [{ errorCode: "NOT_FOUND", message: "The requested resource does not exist" }] };
    if (!this.objectAllowed(userId, def.name, "edit")) return { status: 400, body: [{ errorCode: "INSUFFICIENT_ACCESS_OR_READONLY", message: "insufficient access rights on object id" }] };
    const fields = this.validate(userId, def, body, "edit");
    if ("status" in fields) return fields as MockResponse;
    Object.assign(rec, fields);
    const now = sfDate(this.opts.now());
    rec.LastModifiedDate = now;
    if (def.name === "Case" && "Status" in fields) {
      const closed = rec.Status === "Closed";
      if (closed && !rec.IsClosed) rec.ClosedDate = now;
      if (!closed) rec.ClosedDate = null;
      rec.IsClosed = closed;
    }
    return { status: 204 };
  }

  /** Checks a write body against field metadata and the user's field-level security. Returns clean fields or the error response. */
  private validate(userId: string, def: ObjectDef, body: unknown, op: "create" | "edit"): Rec | MockResponse {
    if (typeof body !== "object" || body === null || Array.isArray(body)) return { status: 400, body: [{ errorCode: "JSON_PARSER_ERROR", message: "The request body is not a JSON object." }] };
    const out: Rec = {};
    const locked: string[] = [];
    for (const [k, v] of Object.entries(body as Rec)) {
      if (k === "attributes") continue;
      const f = this.field(def, k);
      if (!f) return { status: 400, body: [{ errorCode: "INVALID_FIELD", message: `No such column '${k}' on sobject of type ${def.name}` }] };
      if (!this.canWrite(userId, def.name, f, op)) { locked.push(f.name); continue; }
      if (v === null) { out[f.name] = null; continue; }
      const err = this.checkValue(def, f, v);
      if (err) return err;
      out[f.name] = f.type === "reference" ? id18((v as string).slice(0, 15)) : f.type === "datetime" ? sfDate(new Date(String(v))) : v;
    }
    if (locked.length) {
      return { status: 400, body: [{ errorCode: "INVALID_FIELD_FOR_INSERT_UPDATE", message: `Unable to create/update fields: ${locked.join(", ")}. Please check the security settings of this field and verify that it is read/write for your profile or permission set.`, fields: locked }] };
    }
    return out;
  }

  private checkValue(def: ObjectDef, f: FieldDef, v: unknown): MockResponse | null {
    const bad = (errorCode: string, message: string) => ({ status: 400, body: [{ errorCode, message, fields: [f.name] }] });
    switch (f.type) {
      case "boolean":
        if (typeof v !== "boolean") return bad("JSON_PARSER_ERROR", `Cannot deserialize instance of boolean from ${typeof v === "string" ? "VALUE_STRING" : "VALUE_NUMBER_INT"} value ${JSON.stringify(v)} or request may be missing a required field`);
        return null;
      case "int":
        if (typeof v !== "number" || !Number.isInteger(v)) return bad("JSON_PARSER_ERROR", `Cannot deserialize instance of int from VALUE_STRING value ${JSON.stringify(v)} or request may be missing a required field`);
        return null;
      case "datetime":
        if (typeof v !== "string" || Number.isNaN(Date.parse(v))) return bad("INVALID_TYPE_ON_FIELD_IN_RECORD", `${f.name}: value not of required type: ${String(v)}`);
        return null;
      case "reference": {
        if (typeof v !== "string" || !isIdShape(v)) return bad("MALFORMED_ID", `${f.name.replace(/Id$/, "")} ID: id value of incorrect type: ${String(v)}`);
        const to = f.referenceTo![0]!;
        if (v.slice(0, 3) !== SCHEMA[to]!.prefix) return bad("FIELD_INTEGRITY_EXCEPTION", `${f.name.replace(/Id$/, "")} ID: id value of incorrect type: ${v}`);
        if (!this.get(to, v)) return bad("INVALID_CROSS_REFERENCE_KEY", "invalid cross reference id");
        return null;
      }
      default: {
        if (typeof v !== "string") return bad("JSON_PARSER_ERROR", `Cannot deserialize instance of string from ${typeof v === "number" ? "VALUE_NUMBER_INT" : "START_OBJECT"} value or request may be missing a required field`);
        if (f.length && v.length > f.length) return bad("STRING_TOO_LONG", `${f.name}: data value too large: ${v.slice(0, 40)}... (max length=${f.length})`);
        if (f.type === "email" && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return bad("INVALID_EMAIL_ADDRESS", `${f.name}: invalid email address: ${v}`);
        if (f.type === "picklist" && (f.restricted ?? this.opts.restrictedPicklists) && !f.picklist!.includes(v)) return bad("INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST", `${f.name}: bad value for restricted picklist field: ${v}`);
        return null;
      }
    }
  }
}

export { parseSoql };
