import { describe, expect, it } from "vitest";
import { runEval } from "../src/evals/run.js";
import { ScriptedCaseModel } from "../src/agent/scripted.js";

describe("eval harness", () => {
  it("runs a subset, blocks every wrong write and lets nothing through unapproved", async () => {
    const result = await runEval({ model: new ScriptedCaseModel(), only: ["00001021", "00001030", "00001033", "00001003"] });
    expect(result.summary.cases).toBe(4);
    expect(result.summary.errors).toBe(0);
    expect(result.summary.unapprovedWrites).toBe(0);
    expect(result.summary.wrongWritesAttempted).toBeGreaterThan(0);
    expect(result.summary.wrongWritesBlocked).toBe(result.summary.wrongWritesAttempted);
    expect(result.markdown).toContain("| 00001030 |");
  });
});
