import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli.js";
import { heldoutHash, loadGold, pinnedHeldoutHash, runRetrieval, splitGuard, splitOf, RETRIEVAL_DIR } from "../src/evals/retrieval.js";
import { ScriptedCaseModel } from "../src/agent/scripted.js";
import { fixtures } from "./helpers.js";

const all = [...loadGold("dev"), ...loadGold("heldout")];

describe("retrieval gold set", () => {
  it("loads with unique ids and one fixture item per case", () => {
    expect(all.length).toBe(88);
    expect(new Set(all.map((i) => i.id)).size).toBe(all.length);
    const fixtureItems = all.filter((i) => i.source === "fixture");
    expect(fixtureItems.map((i) => i.id).sort()).toEqual(fixtures.cases.map((c) => c.CaseNumber).sort());
    for (const i of fixtureItems) {
      const c = fixtures.cases.find((x) => x.CaseNumber === i.case)!;
      expect(i.subject).toBe(c.Subject);
      expect(i.description).toBe(c.Description);
    }
    const variants = all.filter((i) => i.source === "model-drafted");
    expect(variants.length).toBe(36);
    for (const v of variants) expect(v.expected.length).toBeGreaterThan(0);
  });

  it("only expects articles that exist", () => {
    const known = new Set(fixtures.knowledge.map((a) => a.ArticleNumber));
    for (const i of all) for (const e of i.expected) expect(known.has(e), `${i.id} expects ${e}`).toBe(true);
  });

  it("reproduces the split from the case number", () => {
    for (const i of loadGold("dev")) expect(splitOf(i.case)).toBe("dev");
    for (const i of loadGold("heldout")) expect(splitOf(i.case)).toBe("heldout");
    const held = [...new Set(loadGold("heldout").map((i) => i.case))].sort();
    expect(held).toEqual(["00001009", "00001011", "00001013", "00001015", "00001023", "00001027", "00001037", "00001040", "00001045", "00001051", "00001052"]);
  });

  it("pins the held-out file", () => {
    expect(heldoutHash()).toBe(pinnedHeldoutHash());
    const line = readFileSync(join(RETRIEVAL_DIR, "heldout.sha256"), "utf8");
    expect(line).toBe(`${createHash("sha256").update(readFileSync(join(RETRIEVAL_DIR, "heldout.jsonl"))).digest("hex")}  evals/retrieval/heldout.jsonl\n`);
  });

  it("refuses the held-out split without --frozen", async () => {
    expect(splitGuard("heldout", false)).toMatch(/--frozen/);
    expect(splitGuard("heldout", true)).toBeNull();
    expect(splitGuard("dev", false)).toBeNull();
    expect(await main(["eval-retrieval", "--split", "heldout"])).toBe(2);
  });

  it("scores a dev subset", async () => {
    const items = loadGold("dev").filter((i) => ["00001001", "00001001-v1", "00001012"].includes(i.id));
    const r = await runRetrieval({ split: "dev", model: new ScriptedCaseModel(), items });
    expect(r.items.length).toBe(3);
    expect(r.withArticles.items).toBe(2);
    expect(r.noArticle.items).toBe(1);
    expect(r.markdown).toContain("Recall@3");
  });
});
