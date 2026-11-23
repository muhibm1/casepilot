import { describe, expect, it } from "vitest";
import { typeFor, updateFromTriage } from "../src/agent/run.js";
import type { Triage } from "../src/agent/model.js";
import type { Case } from "../src/types.js";

const t = (over: Partial<Triage>): Triage => ({ category: "Device", priority_facts: "f", priority_rule: "LOW", priority: "Low", summary: "s", escalate_to: "none", reasons: [], duplicate_of: null, ...over });
const c = (over: Partial<Case>): Case => ({ Priority: "Low", Type: null, IsClosed: false, Status: "New", ...over }) as Case;

describe("the case update is built from the triage", () => {
  it("escalates with a Type from the picklist, never the category name", () => {
    expect(updateFromTriage(c({}), t({ category: "Access", escalate_to: "tier2", priority: "High" }))).toEqual({ Status: "Escalated", Priority: "High", Type: "Problem" });
  });

  it("proposes nothing when the triage changes nothing, and never touches a closed case", () => {
    expect(updateFromTriage(c({}), t({}))).toBeNull();
    expect(updateFromTriage(c({ IsClosed: true }), t({ escalate_to: "billing" }))).toBeNull();
  });

  it("corrects priority without escalating", () => {
    expect(updateFromTriage(c({ Priority: "Critical", Type: "Question" }), t({ category: "Other", priority: "Low" }))).toEqual({ Priority: "Low" });
  });

  it("maps legal matters and money to the types that block a close", () => {
    expect(typeFor(t({ category: "Other", category_rule: "K1", escalate_to: "legal_privacy" }))).toBe("Legal Request");
    expect(typeFor(t({ category: "Billing" }))).toBe("Billing");
    expect(typeFor(t({ category: "Feature" }))).toBe("Feature Request");
    expect(typeFor(t({ category: "Cancellation" }))).toBe("Question");
  });
});
