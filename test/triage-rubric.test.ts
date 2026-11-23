import { describe, expect, it } from "vitest";
import { TRIAGE_RUBRIC, triageFromRules } from "../src/agent/triage-rubric.js";
import type { Triage } from "../src/agent/model.js";

const base: Triage = { category: "Device", priority_facts: "f", priority_rule: "LOW", priority: "Low", summary: "s", escalate_to: "none", reasons: [], duplicate_of: null };

describe("category and escalation rubric", () => {
  it("gives the agent every rule id the code maps", () => {
    for (let i = 1; i <= 11; i++) expect(TRIAGE_RUBRIC).toContain(`K${i}.`);
    for (let i = 1; i <= 7; i++) expect(TRIAGE_RUBRIC).toContain(`X${i}.`);
  });

  it("lets the matched rule, not the model's free choice, set category and escalation", () => {
    const t = triageFromRules({ ...base, category_rule: "K6 leaked key", category: "Access", escalation_rule: "X6", escalate_to: "none" });
    expect(t.category).toBe("API");
    expect(t.escalate_to).toBe("tier2");
    expect(triageFromRules({ ...base, category_rule: "k1", escalation_rule: "X1", escalate_to: "none" })).toMatchObject({ category: "Other", escalate_to: "legal_privacy" });
    expect(triageFromRules({ ...base, escalation_rule: "X7", escalate_to: "billing" }).escalate_to).toBe("none");
  });

  it("keeps the model's answer when no known rule id is given", () => {
    expect(triageFromRules({ ...base, category: "Billing", escalate_to: "billing" })).toMatchObject({ category: "Billing", escalate_to: "billing" });
    expect(triageFromRules({ ...base, category_rule: "K99", category: "Data" }).category).toBe("Data");
  });
});
