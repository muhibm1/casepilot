import { join } from "node:path";
import { REPO_ROOT } from "../salesforce/index.js";
import { loadRubric } from "./priority-rubric.js";
import type { Triage } from "./model.js";

/** The written category and escalation policy (policy/triage-rubric.md), from its first rule section on. */
export const TRIAGE_RUBRIC = loadRubric(join(REPO_ROOT, "policy", "triage-rubric.md"), "Category and escalation rubric");

export const CATEGORY: Record<string, Triage["category"]> = {
  K1: "Other", K2: "Other", K3: "Cancellation", K4: "Billing", K5: "Other", K6: "API", K7: "Access", K8: "Feature", K9: "Data", K10: "Device", K11: "Other",
};
export const ESCALATION: Record<string, Triage["escalate_to"]> = {
  X1: "legal_privacy", X2: "billing", X3: "account_manager", X4: "tier2", X5: "tier2", X6: "tier2", X7: "none",
};

/**
 * The rubric rules decide the category and the escalation, not the model's free choice: a triage that
 * names K6 is API and one that names X7 is not escalated, whatever it wrote next to them. A rule id the
 * table does not know leaves that field as the model wrote it.
 */
export function triageFromRules(triage: Triage): Triage {
  const k = /^\s*(K\d+)\b/i.exec(triage.category_rule ?? "");
  const x = /^\s*(X\d+)\b/i.exec(triage.escalation_rule ?? "");
  const category = k ? CATEGORY[k[1]!.toUpperCase()] : undefined;
  const escalate_to = x ? ESCALATION[x[1]!.toUpperCase()] : undefined;
  return { ...triage, ...(category ? { category } : {}), ...(escalate_to ? { escalate_to } : {}) };
}
