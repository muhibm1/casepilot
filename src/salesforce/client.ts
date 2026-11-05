import type { Account, Case, Contact, KnowledgeArticle } from "../types.js";

/**
 * The surface Halyard needs from Salesforce. Two implementations: FixtureClient (in-memory,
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

/** Keyword search shared by both clients: Salesforce SOSL is replaced by this on fixtures, and used as a fallback ranker on REST results. */
export function rankArticles(articles: KnowledgeArticle[], query: string, limit: number): KnowledgeArticle[] {
  const terms = tokenize(query);
  if (terms.length === 0) return articles.slice(0, limit);
  const scored = articles.map((a) => {
    const title = tokenize(a.Title);
    const tags = a.Tags.map((t) => t.toLowerCase());
    const body = tokenize(`${a.Summary} ${a.Body}`);
    let score = 0;
    for (const t of terms) {
      if (tags.some((g) => g === t || g.includes(t))) score += 4;
      if (title.includes(t)) score += 3;
      if (body.includes(t)) score += 1;
    }
    return { a, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((x, y) => y.score - x.score || x.a.ArticleNumber.localeCompare(y.a.ArticleNumber))
    .slice(0, limit)
    .map((s) => s.a);
}

const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "for", "in", "on", "is", "are", "our", "we", "my", "it", "this", "that", "with", "from", "not", "can", "you", "your", "since", "all", "please", "have", "has", "be", "us", "at", "by", "as", "do", "does", "did", "what", "how", "when"]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, ""))
    .filter((w) => w.length > 1 && !STOP.has(w));
}
