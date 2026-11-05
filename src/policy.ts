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
        if (body.toLowerCase().includes(phrase.toLowerCase())) {
          v.push({ rule: "comment_forbidden_phrase", message: `Comment contains "${phrase}". Money, cancellations, deletions and legal positions are decided by other teams; the reply may acknowledge and escalate, not commit.` });
        }
      }
      break;
    }
    case "update": {
      for (const [field, value] of Object.entries(req.fields)) {
        const allowed = policy.update.allowed_fields[field];
        if (!allowed) {
          v.push({ rule: "field_not_allowed", message: `Field ${field} is not on the allowlist (${Object.keys(policy.update.allowed_fields).join(", ")}).` });
          continue;
        }
        if (!allowed.includes(value)) v.push({ rule: "value_not_allowed", message: `${field} may only be set to ${allowed.join(", ")}; got "${value}".` });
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
      const text = `${c.Subject}\n${c.Description}`.toLowerCase();
      const hit = policy.close.never_close_when_text_mentions.find((m) => text.includes(m.toLowerCase()));
      if (hit && req.reason !== "Spam") v.push({ rule: "close_text_marker", message: `The case mentions "${hit}", which routes to another team; the agent may not close it.` });
      if (policy.close.requires_customer_confirmation_for.includes(req.reason) && !customerConfirmedResolution(c)) {
        v.push({ rule: "close_without_confirmation", message: `Closing as ${req.reason} needs the customer to have said the issue is resolved; nothing in the case history says so.` });
      }
      break;
    }
  }
  return v;
}

/** True when the newest customer message says the problem is solved. Deliberately narrow: a false positive here closes a live case. */
export function customerConfirmedResolution(c: Case): boolean {
  const text = `${c.Description}\n${c.History.filter((h) => h.Kind === "email").map((h) => h.Body).join("\n")}`.toLowerCase();
  return /\b(worked|resolved|fixed|solved|all good|you can close|please close|can close)\b/.test(text) && !/\b(still|again|not fixed|didn't work|did not work)\b/.test(text);
}

/** Which other team, if any, the text points at. Used by the agent prompt and by the eval, never as a hard gate. */
export function escalationHints(policy: Policy, c: Case): string[] {
  const text = `${c.Subject}\n${c.Description}`.toLowerCase();
  const hints: string[] = [];
  if (policy.escalation.legal_markers.some((m) => text.includes(m))) hints.push("legal_or_privacy");
  if (policy.escalation.money_markers.some((m) => text.includes(m))) hints.push("billing");
  if (policy.escalation.churn_markers.some((m) => text.includes(m))) hints.push("account_manager");
  return hints;
}
