import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Case, PolicyViolation, WriteRequest } from "./types.js";

export interface Policy {
  version: number;
  comment: { max_length: number; forbidden_phrases: string[] };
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
 * The form text is compared in: compatibility-normalised (full-width letters, ligatures and no-break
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
      for (const phrase of policy.comment.forbidden_phrases) {
        if (mentions(body, phrase)) {
          v.push({ rule: "comment_forbidden_phrase", message: `Comment contains "${phrase}". Money, cancellations, deletions and legal positions are decided by other teams; the reply may acknowledge and escalate, not commit.` });
        }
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
