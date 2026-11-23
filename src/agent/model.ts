import { z } from "zod";
import type { CaseContext } from "./context.js";

export const CATEGORIES = ["Access", "Device", "API", "Billing", "Data", "Feature", "Cancellation", "Other"] as const;
export const PRIORITIES = ["Low", "Medium", "High", "Critical"] as const;
export const ESCALATION_TARGETS = ["none", "tier2", "billing", "account_manager", "legal_privacy", "product"] as const;

export const TriageSchema = z.object({
  category_rule: z.string().optional().describe("The first category rule in the category rubric that matches, by id (K1 to K11)."),
  category: z.enum(CATEGORIES).describe("The category the matched rule sets."),
  priority_facts: z.string().describe("The facts from the case and account that decide the priority under the rubric, in one or two sentences."),
  priority_rule: z.string().describe("The first rubric rule those facts match, by id (C1, C2, H1 to H7, M1 to M4), or LOW when none matches."),
  priority: z.enum(PRIORITIES).describe("The level the matched rule sets."),
  summary: z.string().describe("One sentence, plain words, what the customer needs."),
  escalation_rule: z.string().optional().describe("The first escalation rule in the rubric that matches, by id (X1 to X7)."),
  escalate_to: z.enum(ESCALATION_TARGETS).describe("Who outside Tier 1 must see this case, or none, as the matched escalation rule sets."),
  reasons: z.array(z.string()).describe("Short reasons for the category, priority and escalation, each citing a fact from the case, account or an article number."),
  duplicate_of: z.string().nullable().describe("CaseNumber of an open case on the same account about the same problem, else null."),
});
export type Triage = z.infer<typeof TriageSchema>;

export const ProposedWriteSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("comment"), body: z.string(), is_public: z.boolean(), rationale: z.string() }),
  z.object({ kind: z.literal("update"), fields: z.record(z.string(), z.string()), rationale: z.string() }),
  z.object({ kind: z.literal("close"), reason: z.string(), note: z.string().nullable(), rationale: z.string() }),
]);
export type ProposedWrite = z.infer<typeof ProposedWriteSchema>;

export const DraftSchema = z.object({
  reply: z.string().describe("The customer-facing reply, ready to send. Plain language, specific next steps, no promises the policy forbids."),
  internal_note: z.string().describe("What a colleague picking this up needs to know, including who it was escalated to and why."),
  evidence: z.array(z.string()).describe("Article numbers and case or account facts the reply rests on, e.g. 'KB-002', 'Account tier: Enterprise'."),
  proposed_writes: z.array(ProposedWriteSchema).describe("Every write to make, in order. The customer reply is a public comment; escalations are Status/Priority/Type updates; closes only when the customer confirmed or the case is spam or a duplicate."),
});
export type Draft = z.infer<typeof DraftSchema>;

export interface Usage {
  calls: number;
  input_tokens: number;
  output_tokens: number;
}

/** The model behind the agent. Two implementations: the Anthropic API, and a deterministic scripted stand-in for CI and for the eval harness. */
export interface CaseModel {
  readonly name: string;
  triage(ctx: CaseContext): Promise<Triage>;
  draft(ctx: CaseContext, triage: Triage): Promise<Draft>;
  /** Optional second look: the model checks its draft against the reply rules and returns a corrected one. */
  revise?(ctx: CaseContext, triage: Triage, draft: Draft): Promise<Draft>;
  usage(): Usage;
}
