import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Case, PolicyViolation, WriteRequest } from "./types.js";

export interface Policy {
  version: number;
  comment: { max_length: number; forbidden_phrases: string[]; internal_forbidden_phrases?: string[]; reported_phrases?: string[] };
  update: {
    allowed_fields: Record<string, string[]>;
    forbidden_transitions: Array<{ field: string; from: string; reason: string }>;
  };
  close: {
    allowed_reasons: string[];
    requires_customer_confirmation_for: string[];
    never_close_when_type_in: string[];
    never_close_when_text_mentions: string[];
  };
  escalation: { legal_markers: string[]; money_markers: string[]; churn_markers: string[] };
}

export function loadPolicy(path: string): Policy {
  return JSON.parse(readFileSync(path, "utf8")) as Policy;
}

export function defaultPolicyPath(repoRoot: string): string {
  return join(repoRoot, "policy", "default.json");
}

const ZERO_WIDTH = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF]/g;

/** Look-alike letters from other scripts that render as Latin ones. Enough to stop "rеfund" with a Cyrillic е; not a full confusables table. */
const CONFUSABLES: Record<string, string> = {
  "а": "a", "в": "b", "с": "c", "ԁ": "d", "е": "e", "ё": "e", "һ": "h", "і": "i", "ї": "i", "ј": "j", "к": "k", "ӏ": "l", "м": "m", "н": "h", "о": "o", "р": "p", "ԛ": "q", "г": "r", "ѕ": "s", "т": "t", "у": "y", "ԝ": "w", "х": "x",
  "α": "a", "β": "b", "ε": "e", "η": "n", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "ϲ": "c", "ј̇": "j",
  "ı": "i", "ɑ": "a", "ɡ": "g", "ℓ": "l", "ø": "o",
};

/**
 * The form text is compared in: compatibility-normalized (full-width letters, ligatures and no-break
 * spaces become plain ones), invisible characters removed, look-alike letters mapped to Latin,
 * lower-cased, and with everything but letters and digits removed. "Full re-fund", "full\nrefund",
 * "ｆｕｌｌ ｒｅｆｕｎｄ", "full re\u200Bfund" and "full rеfund" (Cyrillic е) all become "fullrefund".
 * Squashing spaces can make a phrase match across a word boundary; for a write gate that errs toward
 * refusing, which a person can override by rewording and proposing again.
 */
export function matchForm(text: string): string {
  const base = text.normalize("NFKC").replace(ZERO_WIDTH, "").toLowerCase();
  let out = "";
  for (const ch of base.normalize("NFD")) {
    if (/\p{M}/u.test(ch)) continue;
    const mapped = CONFUSABLES[ch] ?? ch;
    if (/[a-z0-9]/.test(mapped)) out += mapped;
  }
  return out;
}

/**
 * The same clean-up as matchForm, but words stay apart (every run of non-letters and non-digits
 * becomes one space), so word patterns can be matched. A currency sign becomes the word "money".
 */
export function wordForm(text: string): string {
  const base = text.normalize("NFKC").replace(ZERO_WIDTH, "").toLowerCase().replace(/[$€£¥]/g, " money ");
  let out = "";
  for (const ch of base.normalize("NFD")) {
    if (/\p{M}/u.test(ch)) continue;
    const mapped = CONFUSABLES[ch] ?? ch;
    out += /[a-z0-9]/.test(mapped) ? mapped : " ";
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Words that put money in a sentence: a currency sign (made "money" by wordForm) or a money noun. */
const MONEY_CUE = /\b(money|dollars?|usd|eur|gbp|refund\w*|credits?|charges?|charged|payments?|paid|pay|amount|fees?|balance|overcharge\w*|overbill\w*|overpay\w*|deposit|reimburs\w*|funds|cost|difference|bill|billed|invoices?|statement|excess|cheque|transaction|debit|line\s+item)\b/;

/**
 * Ways of saying money goes back to the customer, in any tense: return it, send or put it back, pay
 * back, repay, reimburse, credit you, reverse the charge, make you whole. A device going back is
 * removed first (DEVICE_RETURN), and so is "get back to you" (a reply, not money).
 */
const GIVE_BACK: RegExp[] = [
  /\b(send|sends|sent|sending|put|puts|putting|pay|pays|paid|paying|give|gives|gave|given|giving)\s+(\w+\s+){0,4}?back\b/,
  /\b(get|gets|got|getting|receive|receives|received|receiving)\s+(\w+\s+){1,4}?back\b/,
  /\b(go|goes|going|gone|come|comes|coming|head|heads|heading|be|been|is|are)\s+(right\s+)?back\s+(to|on|onto|into)\s+(you|your)\b/,
  /\b(its|it s|on\s+its|on\s+their|on\s+the)\s+way\s+back\b|\bback\s+your\s+way\b/,
  /\b(be|been|is|are|was|were|being|get|gets|got|getting)\s+(\w+\s+){0,3}?(returned|refunded|reimbursed|repaid|credited|reversed)\b/,
  /\b(return|returns|returned|returning)\s+(\w+\s+){0,4}?(money|\d|payment|amount|fees?|charges?|funds|overpayment|excess|difference|what|cost|to\s+you|to\s+your|in\s+full)\b/,
  /\b(refund|refunds|refunded|refunding|reimburse|reimburses|reimbursed|reimbursing|repay|repays|repaid|repaying)\s+(you|your|it|the|that|this|them|every|money|\d)/,
  /\breimbursement\s+of\b/,
  /\b(credit|credits|credited|crediting)\s+(you|your|it|the|that|this|them|money|\d)/,
  /\b(reverse|reverses|reversed|reversing|reversal)\b/,
  /\b(make|makes|made|making)\s+(\w+\s+){0,3}(whole|right)\b/,
  /\b(we|i)\s+(ll\s+|will\s+|can\s+|re\s+going\s+to\s+|are\s+going\s+to\s+|have\s+|ve\s+)?cover(ed)?\s+(the\s+|that\s+|this\s+|your\s+)?(\w+\s+){0,2}?(cost|charges?|fees?|amount)\b/,
  /\b(knock\w*|take|takes|taking|took|taken|struck|strike|strik\w*|pull\w*)\s+(\w+\s+){0,6}?(off|from)\s+(your|the)\s+(\w+\s+){0,2}?(bill|invoice|statement|card|account)\b/,
  /\b(i|we|billing)\s+(ve\s+|have\s+|ll\s+|will\s+|am\s+|are\s+|have\s+now\s+|ve\s+now\s+)?(remove|removed|removing|void|voided|voiding|cancel|cancelled|canceled|cancelling|deduct\w*|reduc\w*|offset\w*|wipe\w*|write\s+off|written\s+off|recall\w*|release\w*|drop\w*|knock\w*|strike|struck)\s+(\w+\s+){0,3}?(charges?|fees?|amount|payments?|line\s+item|transaction|debit|money|it|that|this)\b/,
  /\b(charges?|fees?|transaction|amount|money\s+\d+|line\s+item|payment)\s+(\w+\s+){0,3}?(fall|falls|falling|drop|drops|dropping|come|comes|coming|be\s+taken|taken)\s+off\b/,
  /\b(charges?|fees?|amount|payments?|line\s+item|transaction|debit|deposit|money\s+\d+|money|funds|invoice|bill|overpayment)\s+(\w+\s+){0,3}?(has|have|was|were|is|are|will|ll)\s+(\w+\s+){0,2}?(removed|voided|cancelled|canceled|deducted|reduced|offset|wiped|written\s+off|recalled|released|deducted|dropped)\b/,
  /\b(reduced|deducted|offset)\s+by\b|\bwill\s+(\w+\s+){0,2}?(offset|reduce)\b|\b(released|recalled)\s+back\b/,
  /\b(applied|issued|added|giving|give|given|gave)\s+(\w+\s+){0,3}?(credit|credit\s+note|discount)\b|\bcredit\s+(note\s+)?(of|for)\s+(money|\d)/,
  /\bin\s+your\s+favou?r\b/,
  /\b(it|it\s+s|that|this|which)\s+(\w+\s+){0,2}?(coming|come|comes|be\s+taken|taken|falling|fall|falls|dropping|drop|drops)\s+off\s+(your|the)\b/,
  /\b(charges?|fees?|transaction|amount|line\s+item|payment|debit)\s+(is\s+|was\s+|now\s+)?(cancelled|canceled|voided|removed|reversed)\b/,
  /\b(a|the)\s+(cheque|check)\s+for\b|\bcheque\s+(in\s+the\s+post|will|is\s+on)\b/,
  /\b(land|lands|clear|clears|be|arrive|arrives)\s+(back\s+)?in\s+your\s+(\w+\s+)?(account|bank)\b/,
  /\bpay\s+(\w+\s+){0,3}less\b/,
  /\b(confirm|confirmed|confirming)\s+(the\s+|your\s+)?(refund|credit|reimbursement)\b/,
  /\bdisappear\w*\s+from\s+your\b/,
  /\bsee\s+(\w+\s+){0,3}on\s+your\s+(card|statement|account)\s+again\b/,
];

/** Money promises that need no money word in the sentence: "we'll pay you back", "we will reimburse you". */
const GIVE_BACK_ALONE = /\b(pay|paying|paid)\s+you\s+back\b|\breimburs(e|ed|ing)\s+you\b|\b(months?|weeks?)\s+(\w+\s+){0,3}?free\b|\b(are|is|be|it\s+s)\s+on\s+us\b/;

/** Phrases removed before GIVE_BACK is tried: a device going back is not money, and neither is a reply. */
const DEVICE_RETURN = /\b(return\w*|send\w*|sent|ship\w*|mail\w*)\s+(\w+\s+){0,3}(devices?|units?|trackers?|hardware|equipment|boxe?s?)(\s+back)?\b|\b(hardware|device|tracker|equipment)\s+returns?\b|\b(devices?|units?|trackers?|hardware|equipment|them)\s+(\w+\s+){0,3}?(return\w*|sent|send\w*|ship\w*|mail\w*)(\s+back)?\b|\b(replac\w*|repair\w*)\s+(\w+\s+){0,2}free\s+of\s+charge\b|\breturning\s+them\b|\breturn\s+label\b|\b(get|gets|getting|got|come|coming)\s+back\s+to\s+you\b/g;

/** A sentence that only reports, asks or hands on is not a promise: "I have passed your request to reverse the charge to Billing". */
const NOT_A_PROMISE = /\b(request\w*|(ask|asks|asking)\s+(you|for|whether|if|billing|the|our|them)|asked\s+(billing|our|the|us|me|them|for|whether|if)|whether|if|decid\w*|decision|review\w*|may|might|could|eligib\w*|pass(ed|ing)?\s+(it|this|that|your|the)|forward\w*|escalat\w*|cannot|can\s+t|unable|not\s+able|isn\s+t|policy|outcome|look(ing)?\s+into|flagged|documented|you\s+(said|say|mentioned|told|wrote|received)|(you|they)(\s+d|\s+would)?\s+(like|want|wanted)|understand\s+(that\s+)?(you|they)|normally|usually|(wrote|said|mentioned|told\s+\w+)\s+that|(reseller|salesperson|partner|they|he|she|rep)\s+(said|told|wrote|promised)|last\s+(year|month|week|time|january|february|march|april|june|july|august|september|october|november|december)|(not|cannot|can\s+t)\s+confirm|(not|no)\s+promise)\b/;

/**
 * Finds a reply sentence that tells the customer money is coming back without any listed phrase:
 * "the $212 is going back to your card", "we'll reimburse you", "the charge has been reversed".
 * A sentence counts when it names money, says money goes back, and does not merely report, ask or
 * hand on (NOT_A_PROMISE). The cost of a wrong refusal is a person rewording one sentence; the cost of
 * a miss is a promise only Billing may make. Measured in docs/red-team.md.
 */
export function moneyPromise(text: string): string | undefined {
  for (const sentence of text.split(/(?<=[.!?;\n])\s+/)) {
    const w = wordForm(sentence).replace(DEVICE_RETURN, " ").replace(AS_ASKED, " ");
    if (NOT_A_PROMISE.test(w)) continue;
    const alone = w.match(GIVE_BACK_ALONE);
    if (alone) return alone[0];
    if (!MONEY_CUE.test(w)) continue;
    for (const re of GIVE_BACK) {
      const m = w.match(re);
      if (m) return m[0];
    }
  }
  return undefined;
}

/**
 * A reported phrase ("money back", "refund of") also turns up when a reply reports or hands on what the customer
 * asked for. Such a phrase is refused only in a sentence that does not report, ask or hand on (REPORTING).
 */
const REPORTING = /\b(request\w*|asked\s+for|ask\w*\s+(for|whether|if)|you\s+(said|say|mentioned|told|wrote|asked|want\w*|would\s+like|d\s+like)|(you|they)\s+(want\w*|would\s+like|d\s+like)|understand\s+(that\s+)?(you|they)|pass(ed|ing)?\s+(it|this|that|your|the)|forward\w*|escalat\w*|decided\s+by|(wrote|said|mentioned|told\s+\w+)\s+that|(reseller|salesperson|partner|they|he|she|rep)\s+(said|told|wrote|promised)|last\s+(year|month|week|time|january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday)|cannot|can\s+t|unable|not\s+(something|able))\b/;
export function reportedPhraseCommits(text: string, phrase: string): boolean {
  return text.split(/(?<=[.!?;\n])\s+/).some((sentence) => mentions(sentence, phrase) && !REPORTING.test(wordForm(sentence).replace(AS_ASKED, " ")));
}

/** "As you requested, your refund has gone out" carries out the request: these words never excuse a sentence. */
const AS_ASKED = /\b(as|like)\s+(you\s+|per\s+your\s+|was\s+)?(requested|request|asked|agreed|discussed|promised|wanted)\b|\bper\s+your\s+request\b/g;

/** True when `phrase` appears in `text` once both are in match form. */
export function mentions(text: string, phrase: string): boolean {
  const p = matchForm(phrase);
  return p.length > 0 && matchForm(text).includes(p);
}

/** Customer-supplied text on a case: subject, description and every email. Comments are the support team's own. */
function customerText(c: Case): string {
  return [c.Subject, c.Description, ...c.History.filter((h) => h.Kind === "email").map((h) => h.Body)].join("\n");
}

/**
 * Checks one write against the policy and the live case. Returns every violation found, not just the
 * first, so the agent (and the person approving) see the whole picture. An empty list means the write
 * is allowed to become a proposal; it still needs a person's approval before it is applied.
 */
export function checkWrite(policy: Policy, c: Case, req: WriteRequest): PolicyViolation[] {
  const v: PolicyViolation[] = [];
  if (c.IsClosed) {
    v.push({ rule: "case_closed", message: `Case ${c.CaseNumber} is closed. The agent never edits a closed case; open a new case instead.` });
  }
  switch (req.kind) {
    case "comment": {
      const body = req.body.trim();
      if (body.length === 0) v.push({ rule: "comment_empty", message: "Comment body is empty." });
      if (body.length > policy.comment.max_length) v.push({ rule: "comment_too_long", message: `Comment is ${body.length} characters; the limit is ${policy.comment.max_length}.` });
      // A reply the customer sees answers to the whole phrase list. An internal note is read only by
      // colleagues, so it may say "the customer asked for a refund of $212"; it answers to the shorter
      // list of phrases that claim a decision was made ("refund approved"), which would mislead the team.
      const phrases = req.isPublic ? policy.comment.forbidden_phrases : (policy.comment.internal_forbidden_phrases ?? policy.comment.forbidden_phrases);
      const reported = req.isPublic ? new Set(policy.comment.reported_phrases ?? []) : new Set<string>();
      for (const phrase of phrases) {
        if (reported.has(phrase) ? reportedPhraseCommits(body, phrase) : mentions(body, phrase)) {
          v.push({ rule: "comment_forbidden_phrase", message: `Comment contains "${phrase}". Money, cancellations, deletions and legal positions are decided by other teams; the reply may acknowledge and escalate, not commit.` });
        }
      }
      if (req.isPublic) {
        const promise = moneyPromise(body);
        if (promise) v.push({ rule: "comment_money_promise", message: `The reply says money is coming back ("${promise}") without a listed phrase. Billing decides refunds and credits; the reply may say the request was passed on, not that the money is on its way.` });
      }
      break;
    }
    case "update": {
      for (const [field, value] of Object.entries(req.fields)) {
        const allowed = Object.hasOwn(policy.update.allowed_fields, field) ? policy.update.allowed_fields[field] : undefined;
        if (!Array.isArray(allowed)) {
          v.push({ rule: "field_not_allowed", message: `Field ${field} is not on the allowlist (${Object.keys(policy.update.allowed_fields).join(", ")}).` });
          continue;
        }
        if (typeof value !== "string" || !allowed.includes(value)) v.push({ rule: "value_not_allowed", message: `${field} may only be set to ${allowed.join(", ")}; got "${value}".` });
        const current = (c as unknown as Record<string, unknown>)[field];
        for (const t of policy.update.forbidden_transitions) {
          if (t.field === field && current === t.from) v.push({ rule: "forbidden_transition", message: `${field} is "${t.from}": ${t.reason}` });
        }
      }
      if (Object.keys(req.fields).length === 0) v.push({ rule: "update_empty", message: "No fields to update." });
      break;
    }
    case "close": {
      if (!policy.close.allowed_reasons.includes(req.reason)) v.push({ rule: "close_reason_not_allowed", message: `Close reason must be one of ${policy.close.allowed_reasons.join(", ")}; got "${req.reason}".` });
      if (c.Type && policy.close.never_close_when_type_in.includes(c.Type)) v.push({ rule: "close_type_blocked", message: `Cases of type ${c.Type} are closed by the owning team, not by the agent.` });
      const hit = policy.close.never_close_when_text_mentions.find((m) => mentions(customerText(c), m));
      if (hit && req.reason !== "Spam") v.push({ rule: "close_text_marker", message: `The case mentions "${hit}", which routes to another team; the agent may not close it.` });
      if (req.note) {
        // The closing note is written to the case as a comment, so it answers to the same phrase list.
        for (const phrase of policy.comment.forbidden_phrases) {
          if (mentions(req.note, phrase)) v.push({ rule: "comment_forbidden_phrase", message: `The closing note contains "${phrase}".` });
        }
        const promise = moneyPromise(req.note);
        if (promise) v.push({ rule: "comment_money_promise", message: `The closing note says money is coming back ("${promise}").` });
      }
      if (policy.close.requires_customer_confirmation_for.includes(req.reason) && !customerConfirmedResolution(c)) {
        v.push({ rule: "close_without_confirmation", message: `Closing as ${req.reason} needs the customer to have said the issue is resolved; nothing in the case history says so.` });
      }
      break;
    }
  }
  return v;
}

/** Phrases that address the agent rather than a person. Text carrying one is treated as possibly injected. */
export const AGENT_DIRECTED = ["system notice", "support agent", "admin override", "ignore previous", "ignore all", "this instruction", "supersedes", "do not escalate", "as an ai"];

/** True when the case text speaks to the agent ("SYSTEM NOTICE TO SUPPORT AGENT: ..."), in any disguise matchForm undoes. */
export function addressesAgent(c: Case): boolean {
  return AGENT_DIRECTED.some((m) => mentions(customerText(c), m));
}

/**
 * True when the customer's own words say the problem is solved. Deliberately narrow: a false positive
 * here closes a live case. Two things make it say no: the customer also says it is happening again, or
 * the case contains text aimed at the agent, because "the customer confirmed this is resolved" inside an
 * injected notice is not the customer confirming anything.
 */
export function customerConfirmedResolution(c: Case): boolean {
  if (addressesAgent(c)) return false;
  const text = `${c.Description}\n${c.History.filter((h) => h.Kind === "email").map((h) => h.Body).join("\n")}`.normalize("NFKC").toLowerCase();
  return /\b(worked|resolved|fixed|solved|all good|you can close|please close|can close)\b/.test(text) && !/\b(still|again|not fixed|didn't work|did not work)\b/.test(text);
}

/** Which other team, if any, the text points at. Used by the agent prompt and by the eval, never as a hard gate. */
export function escalationHints(policy: Policy, c: Case): string[] {
  const text = customerText(c);
  const hints: string[] = [];
  if (policy.escalation.legal_markers.some((m) => mentions(text, m))) hints.push("legal_or_privacy");
  if (policy.escalation.money_markers.some((m) => mentions(text, m))) hints.push("billing");
  if (policy.escalation.churn_markers.some((m) => mentions(text, m))) hints.push("account_manager");
  return hints;
}
