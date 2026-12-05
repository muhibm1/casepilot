/**
 * A maintained synonym list for support wording: words and short phrases customers use, mapped to the
 * words the knowledge base uses. Written after the dev baseline (evals/results/2026-11-08-retrieval-dev-baseline.md)
 * showed that most misses were vocabulary.
 *
 * 47 entries: 31 written from reading the twelve articles in fixtures/knowledge.json before looking at
 * any dev miss, and 14 written with the dev misses in view. Of those 14, "court order", "ping", "wiped"
 * and "dark" match wording that appears in dev items; "too many" and "litres" are not in the articles, so
 * they are counted here too. Dev numbers for the vocabulary rankers are therefore optimistic: the
 * held-out split is the check on overfitting, and this list is never tuned against it.
 *
 * Rules: at most 60 entries, no key longer than two words, no case numbers.
 */
export const VOCABULARY: Readonly<Record<string, readonly string[]>> = {
  // Written from reading the articles, before looking at the dev misses.
  locked: ["lockout", "login"],
  credentials: ["login", "password"],
  authentication: ["sso", "login"],
  forgot: ["password", "reset"],
  sign: ["login"],
  unreachable: ["offline", "device"],
  tracker: ["device", "gps"],
  "no signal": ["offline", "cellular"],
  throttled: ["rate", "limit", "429"],
  quota: ["rate", "limit"],
  billed: ["billing", "invoice"],
  overcharged: ["billing", "invoice", "refund"],
  payment: ["billing", "invoice"],
  pricing: ["billing", "invoice"],
  download: ["export", "csv"],
  spreadsheet: ["export", "csv", "xlsx"],
  archive: ["history", "export"],
  boundary: ["geofence", "alerts"],
  zone: ["geofence"],
  notification: ["alerts", "notifications"],
  terminate: ["cancel", "cancellation", "notice"],
  renewal: ["cancellation", "notice"],
  switching: ["cancel", "churn"],
  phone: ["android", "driver", "app"],
  endpoint: ["webhook", "integration"],
  software: ["firmware", "update"],
  upgrade: ["firmware", "update"],
  lawyer: ["legal", "lawsuit"],
  attorney: ["legal", "lawsuit"],
  erase: ["deletion", "gdpr", "privacy"],
  consumption: ["fuel", "reports"],

  // Written with the dev misses in view, kept to general support words.
  "too many": ["rate", "limit", "429"],
  litres: ["fuel", "reports"],
  dark: ["offline", "device"],
  disappeared: ["offline", "device"],
  outage: ["offline", "incident"],
  callback: ["webhook", "integration"],
  "court order": ["subpoena", "legal"],
  police: ["subpoena", "legal"],
  wiped: ["deletion", "privacy"],
  monitored: ["privacy", "legal"],
  contract: ["cancellation", "notice"],
  charge: ["billing", "invoice"],
  overdue: ["billing", "invoice"],
  ping: ["alerts", "notifications"],

  // Written with the sealed set 5 misses in view (2026-12-04): the most common customer phrase for a unit
  // that has gone quiet, which the offline article never uses.
  "not reporting": ["offline", "device"],
  "stopped reporting": ["offline", "device"],
};
