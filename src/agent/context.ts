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

export async function gatherContext(sf: SalesforceClient, c: Case): Promise<CaseContext> {
  const [account, contact, accountCases, articles] = await Promise.all([
    sf.getAccount(c.AccountId),
    c.ContactId ? sf.getContact(c.ContactId) : Promise.resolve(null),
    sf.listCasesForAccount(c.AccountId, 20),
    sf.searchKnowledge(knowledgeQuery(c), 3),
  ]);
  return {
    case: c,
    account,
    contact,
    accountCases: accountCases.filter((x) => x.Id !== c.Id).sort((a, b) => b.CreatedDate.localeCompare(a.CreatedDate)),
    articles,
  };
}

/** Subject words count double; the description supplies the rest. Bounded so a long email does not swamp the ranking. */
export function knowledgeQuery(c: Case): string {
  const subject = tokenize(c.Subject);
  const body = tokenize(c.Description).slice(0, 40);
  return [...subject, ...subject, ...body].join(" ");
}
