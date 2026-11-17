import { describe, expect, it } from "vitest";
import { PRIORITY_RUBRIC, priorityFromRule } from "../src/agent/priority-rubric.js";
import type { Triage } from "../src/agent/model.js";

const base: Triage = { category: "Device", priority_facts: "f", priority_rule: "LOW", priority: "Low", summary: "s", escalate_to: "none", reasons: [], duplicate_of: null };

describe("priority rubric", () => {
  it("is loaded from policy/priority-rubric.md with every rule id", () => {
    for (const id of ["C1", "C2", "H1", "H2", "H3", "H4", "H5", "H6", "H7", "M1", "M2", "M3", "M4"]) expect(PRIORITY_RUBRIC).toContain(`${id}.`);
  });

  it("lets the matched rule set the level, not the model's free choice", () => {
    expect(priorityFromRule({ ...base, priority_rule: "H4", priority: "Medium" }).priority).toBe("High");
    expect(priorityFromRule({ ...base, priority_rule: "C1 whole fleet", priority: "High" }).priority).toBe("Critical");
    expect(priorityFromRule({ ...base, priority_rule: "m2", priority: "Low" }).priority).toBe("Medium");
    expect(priorityFromRule({ ...base, priority_rule: "LOW", priority: "High" }).priority).toBe("Low");
  });

  it("keeps the model's priority when no rule id is named", () => {
    expect(priorityFromRule({ ...base, priority_rule: "scripted", priority: "Medium" }).priority).toBe("Medium");
  });
});
