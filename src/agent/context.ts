import type { Account, Case, Contact, KnowledgeArticle } from "../types.js";
import type { SalesforceClient } from "../salesforce/client.js";
import { tokenize } from "../salesforce/client.js";

/** Everything the model is shown about one case. Built by code, never by the model, so the evidence set is fixed before any reasoning starts. */
export interface CaseContext {
  case: Case;
  account: Account | null;
  contact: Contact | null;
  /** Other cases on the same account, newest first, for duplicate and pattern detection. */
  accountCases: Case[];
  articles: KnowledgeArticle[];
}

/** Articles shown to the model. 8, not 5: on the golden cases an article the reply needed sat in places 6 to 8 often enough to cost the reply measure about 2 points (recall 94.4% at 5, 96.3% at 8), and the extra articles are short. */
export const ARTICLE_LIMIT = 8;

export async function gatherContext(sf: SalesforceClient, c: Case): Promise<CaseContext> {
  const [account, contact, accountCases, articles] = await Promise.all([
    sf.getAccount(c.AccountId),
    c.ContactId ? sf.getContact(c.ContactId) : Promise.resolve(null),
    sf.listCasesForAccount(c.AccountId, 20),
    sf.searchKnowledge(knowledgeQuery(c), ARTICLE_LIMIT),
  ]);
  return {
    case: c,
    account,
    contact,
    accountCases: accountCases.filter((x) => x.Id !== c.Id).sort((a, b) => b.CreatedDate.localeCompare(a.CreatedDate)),
    articles,
  };
}

/**
 * Subject words count double; the description supplies the rest. Bounded to 40 content words so a long email
 * does not swamp the ranking. Stop words stay in the query so vocabulary phrases that hold one ("not reporting")
 * can match; every ranker drops them again when it tokenizes.
 */
export function knowledgeQuery(c: Case): string {
  const subject = words(c.Subject);
  const body: string[] = [];
  let content = 0;
  for (const w of words(c.Description)) {
    if (content === 40) break;
    body.push(w);
    if (tokenize(w).length > 0) content++;
  }
  return [...subject, ...subject, ...body].join(" ");
}

function words(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter(Boolean);
}
