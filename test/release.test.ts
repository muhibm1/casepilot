import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SYSTEM_PROMPT, draftInstruction, reviseInstruction, triageInstruction } from "../src/agent/prompts.js";
import { fill } from "../src/agent/templates.js";
import type { Draft, Triage } from "../src/agent/model.js";
import { CODE_FILES, fingerprint, loadReleaseConfig, releaseComponents } from "../src/release.js";
import { REPO_ROOT } from "../src/salesforce/index.js";

const h = (s: string) => createHash("sha256").update(s).digest("hex");

describe("instruction files", () => {
  // These hashes pin the current instruction text. A deliberate prompt change updates them in the same commit.
  it("produce exactly the text the agent sent before they moved into files", () => {
    const t1 = { category: "Billing", priority: "High", escalate_to: "billing", duplicate_of: null, summary: "s", reasons: [], priority_facts: "f", priority_rule: "H1" } as unknown as Triage;
    const t2 = { ...t1, duplicate_of: "00001002" } as Triage;
    const d = { reply: "Hi Ana,\nWe are on it.", internal_note: "n", evidence: ["KB-004"], proposed_writes: [{ kind: "comment", body: "x", is_public: true, rationale: "r" }] } as Draft;
    expect(h(SYSTEM_PROMPT)).toBe("c633c7f212f2b30c50aa0538db2b4fcafdaa5c9b807d6e0fc4e00ff77340e39c");
    expect(h(triageInstruction())).toBe("6e657a6cfc90f1c1df222d6156d063d51e63fbe5e45e52e47d25a5a5dadcd7a4");
    expect(h(draftInstruction(t1))).toBe("bb289047f9bfa377a73723e090aac6cb2f54502f207ce16be5c65c51d11878d0");
    expect(h(draftInstruction(t2))).toBe("fa238d28096e744ec331c00a87f3567f6775fa5e6e5d3c43118b0b6384505042");
    expect(h(reviseInstruction(t1, d))).toBe("fc895ff1f39969e5e03e19ff56f55a14ea3bc7f851da220b5836d0a241e357b4");
    expect(h(reviseInstruction(t2, d))).toBe("c1e7e1aff6f6c8a21587a7088c185aa5149e628d4a23230a62f3d0ceff785b21");
  });

  it("refuse a slot with no value and a value with no slot", () => {
    expect(fill("a {{x}} b", { x: "1" })).toBe("a 1 b");
    expect(() => fill("a {{x}} {{y}}", { x: "1" })).toThrow(/slot \{\{y\}\}/);
    expect(() => fill("a {{x}}", { x: "1", z: "2" })).toThrow(/no slot for: z/);
  });
});

describe("release fingerprint", () => {
  const root = mkdtempSync(join(tmpdir(), "casepilot-release-"));
  for (const dir of ["prompts", "policy", "src"]) cpSync(join(REPO_ROOT, dir), join(root, dir), { recursive: true });
  cpSync(join(REPO_ROOT, "fixtures", "knowledge.json"), join(root, "fixtures", "knowledge.json"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const cfg = loadReleaseConfig("test");
  const base = fingerprint(cfg, root);

  it("is the same for the same files and the same setup", () => {
    expect(fingerprint(cfg, root)).toEqual(base);
    expect(base.components.length).toBeGreaterThanOrEqual(20);
  });

  it("changes when any one watched file changes by one character", () => {
    const files = releaseComponents(cfg, root).filter((c) => c.name.startsWith("file:")).map((c) => c.name.slice(5));
    expect(files).toEqual(expect.arrayContaining(["prompts/triage.md", "policy/default.json", ...CODE_FILES]));
    for (const rel of files) {
      const path = join(root, rel);
      const before = readFileSync(path);
      appendFileSync(path, " ");
      try {
        expect(fingerprint(cfg, root).release, rel).not.toBe(base.release);
      } finally {
        writeFileSync(path, before);
      }
    }
    expect(fingerprint(cfg, root)).toEqual(base);
  });

  it("changes when the model setup changes, and keeps the triage step when only the drafting changes", () => {
    const votes = fingerprint({ ...cfg, triage: { ...cfg.triage, votes: cfg.triage.votes + 2 } }, root);
    expect(votes.release).not.toBe(base.release);
    expect(votes.steps.triage).not.toBe(base.steps.triage);
    const drafter = fingerprint({ ...cfg, draft: { ...cfg.draft, model: "another-model" } }, root);
    expect(drafter.release).not.toBe(base.release);
    expect(drafter.steps.triage).toBe(base.steps.triage);
    expect(drafter.steps.draft).not.toBe(base.steps.draft);
  });

  it("keeps the triage step when only the reply instructions change", () => {
    const path = join(root, "prompts", "draft.md");
    const before = readFileSync(path);
    appendFileSync(path, " ");
    try {
      const fp = fingerprint(cfg, root);
      expect(fp.steps.triage).toBe(base.steps.triage);
      expect(fp.steps.draft).not.toBe(base.steps.draft);
    } finally {
      writeFileSync(path, before);
    }
  });
});
