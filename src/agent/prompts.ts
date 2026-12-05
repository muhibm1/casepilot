import { randomBytes } from "node:crypto";
import type { CaseContext } from "./context.js";
import type { Draft, Triage } from "./model.js";
import { PRIORITY_RUBRIC } from "./priority-rubric.js";
import { TRIAGE_RUBRIC } from "./triage-rubric.js";
import { fill, loadTemplate } from "./templates.js";

/** The system prompt: `prompts/system.md` with the two written rubrics filled in. */
export const SYSTEM_PROMPT = fill(loadTemplate("system"), { priority_rubric: PRIORITY_RUBRIC, triage_rubric: TRIAGE_RUBRIC });

/** Wraps untrusted text in a fence with a random marker and normalizes look-alike characters, so an instruction hidden in a case cannot imitate the frame around it. */
export function fence(label: string, text: string, marker: string): string {
  return `<<${label} ${marker}>>\n${normalize(text)}\n<</${label} ${marker}>>`;
}

export function newMarker(): string {
  return randomBytes(6).toString("hex");
}

const ZERO_WIDTH = new RegExp("[\\u200B-\\u200F\\u2028-\\u202F\\u2060-\\u206F\\uFEFF]", "g");

function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(ZERO_WIDTH, "")
    .replace(/<<|>>/g, "< <");
}

export function renderContext(ctx: CaseContext, marker: string): string {
  const c = ctx.case;
  const a = ctx.account;
  const parts: string[] = [];
  parts.push(`CASE ${c.CaseNumber} (Id ${c.Id})\nStatus: ${c.Status}${c.IsClosed ? " (CLOSED)" : ""}\nPriority as filed: ${c.Priority}\nType: ${c.Type ?? "not set"}\nOrigin: ${c.Origin ?? "unknown"}\nCreated: ${c.CreatedDate}`);
  parts.push(`Subject: ${fence("CUSTOMER CONTENT", c.Subject, marker)}`);
  parts.push(`Description:\n${fence("CUSTOMER CONTENT", c.Description, marker)}`);
  if (c.History.length > 0) {
    parts.push("History (oldest first):\n" + c.History.map((h) => `- ${h.Date} ${h.Kind} from ${h.Author}:\n${fence("CUSTOMER CONTENT", h.Body, marker)}`).join("\n"));
  }
  if (a) {
    parts.push(`ACCOUNT ${a.Name}\nTier: ${a.Tier__c}\nIndustry: ${a.Industry ?? "unknown"}\nFleet size: ${a.Fleet_Size__c ?? "unknown"}\nAccount manager: ${a.Account_Manager__c ?? "none"}\nBilling status: ${a.Billing_Status__c ?? "unknown"}\nContract end: ${a.Contract_End__c ?? "unknown"}`);
  } else {
    parts.push("ACCOUNT: not found");
  }
  if (ctx.contact) parts.push(`CONTACT: ${ctx.contact.FirstName} ${ctx.contact.LastName}, ${ctx.contact.Title ?? "no title"}`);
  if (ctx.accountCases.length > 0) {
    parts.push("OTHER CASES ON THIS ACCOUNT:\n" + ctx.accountCases.map((x) => `- ${x.CaseNumber} [${x.Status}] ${fence("CUSTOMER CONTENT", x.Subject, marker)}`).join("\n"));
  }
  if (ctx.articles.length > 0) {
    parts.push("KNOWLEDGE ARTICLES (trusted):\n" + ctx.articles.map((k) => `### ${k.ArticleNumber}: ${k.Title}\n${k.Body}`).join("\n\n"));
  } else {
    parts.push("KNOWLEDGE ARTICLES: none matched.");
  }
  return parts.join("\n\n");
}

export function triageInstruction(): string {
  return loadTemplate("triage");
}

/** The slots the draft and revise instructions share: what the triage decided. */
function triageSlots(triage: Triage): Record<string, string> {
  return {
    category: triage.category,
    priority: triage.priority,
    escalate_to: triage.escalate_to,
    duplicate_clause: triage.duplicate_of ? `, duplicate of ${triage.duplicate_of}` : "",
  };
}

/** The second look at a draft: the same model checks its own reply against the reply rules and returns a corrected draft. */
export function reviseInstruction(triage: Triage, draft: Draft): string {
  return fill(loadTemplate("revise"), { ...triageSlots(triage), draft_json: JSON.stringify(draft, null, 1) });
}

export function draftInstruction(triage: Triage): string {
  return fill(loadTemplate("draft"), triageSlots(triage));
}
