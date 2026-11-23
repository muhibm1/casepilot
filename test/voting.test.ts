import { describe, expect, it } from "vitest";
import { VotingModel, voteTriage } from "../src/agent/voting.js";
import type { CaseModel, Triage } from "../src/agent/model.js";

const t = (over: Partial<Triage>): Triage => ({ category: "Device", priority_facts: "f", priority_rule: "LOW", priority: "Low", summary: "s", escalate_to: "none", reasons: [], duplicate_of: null, ...over });

describe("triage voting", () => {
  it("keeps the majority for each call, after the rubric tables have applied", () => {
    const v = voteTriage([
      t({ priority_rule: "M1", category_rule: "K10", escalation_rule: "X7" }),
      t({ priority_rule: "H6", category_rule: "K3", escalation_rule: "X3" }),
      t({ priority_rule: "M1", category_rule: "K10", escalation_rule: "X3" }),
    ]);
    expect(v).toMatchObject({ priority: "Medium", category: "Device", escalate_to: "account_manager" });
  });

  it("asks the inner model as many times as told and drafts once", async () => {
    let triages = 0;
    let drafts = 0;
    const inner: CaseModel = {
      name: "fake",
      triage: async () => { triages++; return t({}); },
      draft: async () => { drafts++; return { reply: "r", internal_note: "n", evidence: [], proposed_writes: [] }; },
      usage: () => ({ calls: 0, input_tokens: 0, output_tokens: 0 }),
    };
    const m = new VotingModel(inner, 3);
    const tri = await m.triage({} as never);
    await m.draft({} as never, tri);
    expect(triages).toBe(3);
    expect(drafts).toBe(1);
    expect(m.name).toBe("fake-vote3");
    expect(() => new VotingModel(inner, 0)).toThrow();
  });

  it("passes the second look through to the inner model, and keeps the draft when it has none", async () => {
    const d = { reply: "r", internal_note: "n", evidence: [], proposed_writes: [] };
    const base: CaseModel = {
      name: "fake",
      triage: async () => t({}),
      draft: async () => d,
      usage: () => ({ calls: 0, input_tokens: 0, output_tokens: 0 }),
    };
    expect(await new VotingModel(base, 1).revise({} as never, t({}), d)).toBe(d);
    const withRevise: CaseModel = { ...base, revise: async () => ({ ...d, reply: "fixed" }) };
    expect((await new VotingModel(withRevise, 1).revise({} as never, t({}), d)).reply).toBe("fixed");
  });
});
