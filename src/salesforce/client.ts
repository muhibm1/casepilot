import { rankWith, type Ranker } from "./rank.js";
import type { Account, Case, Contact, KnowledgeArticle } from "../types.js";

/**
 * The surface CasePilot needs from Salesforce. Two implementations: FixtureClient (in-memory,
 * seeded from fixtures/) and RestClient (the real REST API). The agent, the MCP server, the
 * policy engine and the evals only see this interface, so a case that passes the eval against
 * fixtures runs the same code path against a real org.
 */
export interface SalesforceClient {
  readonly kind: "fixture" | "rest";
  getCaseByNumber(caseNumber: string): Promise<Case | null>;
  getCaseById(id: string): Promise<Case | null>;
  listOpenCases(limit?: number): Promise<Case[]>;
  listCasesForAccount(accountId: string, limit?: number): Promise<Case[]>;
  getAccount(id: string): Promise<Account | null>;
  getContact(id: string): Promise<Contact | null>;
  searchKnowledge(query: string, limit?: number): Promise<KnowledgeArticle[]>;
  /** Writes. Only ProposalStore.apply() may call these; the MCP server never exposes them directly. */
  addCaseComment(caseId: string, body: string, isPublic: boolean): Promise<{ id: string }>;
  updateCase(caseId: string, fields: Record<string, string>): Promise<void>;
  closeCase(caseId: string, reason: string, note?: string): Promise<void>;
}

export { tokenize } from "./rank.js";

/** The configuration used unless a caller asks for another; set from the dev results in evals/retrieval/RESULTS.md. */
export const DEFAULT_RANKER: Ranker = "vocab";

/** Article ranking shared by both clients: Salesforce SOSL is replaced by this on fixtures, and used as a fallback ranker on REST results. */
export function rankArticles(articles: KnowledgeArticle[], query: string, limit: number, opts: { ranker?: Ranker | undefined } = {}): KnowledgeArticle[] {
  return rankWith(opts.ranker ?? DEFAULT_RANKER, articles, query, limit);
}
