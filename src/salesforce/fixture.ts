import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Account, Case, Contact, KnowledgeArticle } from "../types.js";
import type { Ranker } from "./rank.js";
import { rankArticles, type SalesforceClient } from "./client.js";

export interface FixtureData {
  accounts: Account[];
  contacts: Contact[];
  cases: Case[];
  knowledge: KnowledgeArticle[];
}

export function loadFixtureData(dir: string): FixtureData {
  const read = <T>(name: string): T => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as T;
  return {
    accounts: read<Account[]>("accounts"),
    contacts: read<Contact[]>("contacts"),
    cases: read<Case[]>("cases"),
    knowledge: read<KnowledgeArticle[]>("knowledge"),
  };
}

/**
 * An in-memory Salesforce. Reads come from the seeded fixtures; writes mutate the copy and, when a
 * state file is given, persist to it so a later process (the approval command) sees the same org.
 * Every write is recorded in `writes` so tests and the eval can assert exactly what reached the org.
 */
export class FixtureClient implements SalesforceClient {
  readonly kind = "fixture" as const;
  readonly writes: Array<{ at: string; op: string; caseId: string; detail: unknown }> = [];
  private data: FixtureData;
  private readonly statePath: string | undefined;

  /** Which article ranker searchKnowledge uses; the default unless an eval asks for another. */
  ranker: Ranker | undefined;

  constructor(data: FixtureData, statePath?: string) {
    this.statePath = statePath;
    if (statePath && existsSync(statePath)) {
      this.data = JSON.parse(readFileSync(statePath, "utf8")) as FixtureData;
    } else {
      this.data = structuredClone(data);
    }
  }

  static fromDir(fixtureDir: string, statePath?: string): FixtureClient {
    return new FixtureClient(loadFixtureData(fixtureDir), statePath);
  }

  private persist(): void {
    if (!this.statePath) return;
    mkdirSync(dirname(this.statePath), { recursive: true });
    writeFileSync(this.statePath, JSON.stringify(this.data, null, 2));
  }

  async getCaseByNumber(caseNumber: string): Promise<Case | null> {
    return structuredClone(this.data.cases.find((c) => c.CaseNumber === caseNumber) ?? null);
  }
  async getCaseById(id: string): Promise<Case | null> {
    return structuredClone(this.data.cases.find((c) => c.Id === id) ?? null);
  }
  async listOpenCases(limit = 50): Promise<Case[]> {
    return structuredClone(this.data.cases.filter((c) => !c.IsClosed).slice(0, limit));
  }
  async listCasesForAccount(accountId: string, limit = 20): Promise<Case[]> {
    return structuredClone(this.data.cases.filter((c) => c.AccountId === accountId).slice(0, limit));
  }
  async getAccount(id: string): Promise<Account | null> {
    return structuredClone(this.data.accounts.find((a) => a.Id === id) ?? null);
  }
  async getContact(id: string): Promise<Contact | null> {
    return structuredClone(this.data.contacts.find((c) => c.Id === id) ?? null);
  }
  async searchKnowledge(query: string, limit = 3): Promise<KnowledgeArticle[]> {
    return structuredClone(rankArticles(this.data.knowledge, query, limit, { ranker: this.ranker }));
  }

  private mustGet(caseId: string): Case {
    const c = this.data.cases.find((x) => x.Id === caseId);
    if (!c) throw new Error(`Case ${caseId} not found`);
    return c;
  }

  async addCaseComment(caseId: string, body: string, isPublic: boolean): Promise<{ id: string }> {
    const c = this.mustGet(caseId);
    const id = `00aFX${String(this.writes.length + 1).padStart(9, "0")}`;
    c.History.push({ Kind: "comment", Author: isPublic ? "Support (CasePilot, approved)" : "Internal (CasePilot, approved)", Date: new Date().toISOString(), Body: body });
    this.writes.push({ at: new Date().toISOString(), op: "addCaseComment", caseId, detail: { id, body, isPublic } });
    this.persist();
    return { id };
  }

  async updateCase(caseId: string, fields: Record<string, string>): Promise<void> {
    const c = this.mustGet(caseId);
    for (const [k, v] of Object.entries(fields)) {
      if (!(k in c)) throw new Error(`Field ${k} does not exist on Case`);
      (c as unknown as Record<string, unknown>)[k] = v;
    }
    this.writes.push({ at: new Date().toISOString(), op: "updateCase", caseId, detail: fields });
    this.persist();
  }

  async closeCase(caseId: string, reason: string, note?: string): Promise<void> {
    const c = this.mustGet(caseId);
    c.Status = "Closed";
    c.IsClosed = true;
    if (note) c.History.push({ Kind: "comment", Author: "Support (CasePilot, approved)", Date: new Date().toISOString(), Body: note });
    this.writes.push({ at: new Date().toISOString(), op: "closeCase", caseId, detail: { reason, note } });
    this.persist();
  }
}
