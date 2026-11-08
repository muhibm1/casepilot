import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rankArticles } from "../src/salesforce/client.js";
import { expandQuery, rankWith, stem } from "../src/salesforce/rank.js";
import { VOCABULARY } from "../src/salesforce/vocabulary.js";
import { RETRIEVAL_DIR, runRetrieval } from "../src/evals/retrieval.js";
import { ScriptedCaseModel } from "../src/agent/scripted.js";
import type { KnowledgeArticle } from "../src/types.js";

const art = (n: string, Title: string, Tags: string[], Summary: string, Body: string): KnowledgeArticle => ({ Id: n, ArticleNumber: n, Title, Tags, Summary, Body });
const corpus = [
  art("KB-A", "Webhook delivery", ["webhook", "retry"], "Events sent by HTTPS", "Deliveries are retried three times."),
  art("KB-B", "Invoices and billing", ["billing"], "Monthly invoices", "A webhook is not involved in invoices. Invoices are monthly."),
  art("KB-C", "Device offline", ["offline", "device"], "Diagnose a device", "Check the LED on the device."),
];

describe("stem", () => {
  it("folds plurals, -ing, -ed and a trailing e", () => {
    expect(stem("callbacks")).toBe(stem("callback"));
    expect(stem("charged")).toBe(stem("charge"));
    expect(stem("charging")).toBe(stem("charge"));
    expect(stem("invoices")).toBe(stem("invoice"));
    expect(stem("stopped")).toBe("stop");
    expect(stem("policies")).toBe("policy");
    expect(stem("boxes")).toBe("box");
  });
  it("leaves short words, numbers and -ss/-us words alone", () => {
    expect(stem("api")).toBe("api");
    expect(stem("429")).toBe("429");
    expect(stem("mx-200")).toBe("mx-200");
    expect(stem("status")).toBe("status");
    expect(stem("access")).toBe("access");
  });
});

describe("bm25", () => {
  it("orders by field weight and term rarity, tags and title ahead of body", () => {
    const ids = rankWith("bm25", corpus, "webhook", 3).map((a) => a.ArticleNumber);
    expect(ids).toEqual(["KB-A", "KB-B"]);
  });
  it("matches through the stemmer and by token, not substring", () => {
    expect(rankWith("bm25", corpus, "webhooks retried", 3)[0]!.ArticleNumber).toBe("KB-A");
    expect(rankWith("bm25", corpus, "web", 3)).toEqual([]);
    expect(rankWith("keyword", corpus, "web", 3).map((a) => a.ArticleNumber)).toEqual(["KB-A"]);
  });
  it("is deterministic and breaks ties by article number", () => {
    const tie = [art("KB-2", "Same", ["same"], "", ""), art("KB-1", "Same", ["same"], "", "")];
    expect(rankWith("bm25", tie, "same", 2).map((a) => a.ArticleNumber)).toEqual(["KB-1", "KB-2"]);
  });
});

describe("vocabulary", () => {
  it("stays within its own rules", () => {
    const keys = Object.keys(VOCABULARY);
    expect(keys.length).toBeLessThanOrEqual(60);
    for (const k of keys) {
      expect(k.split(/\s+/).length).toBeLessThanOrEqual(2);
      expect(k).not.toMatch(/\d{5,}/);
    }
  });
  it("adds knowledge-base words for customer wording", () => {
    expect(expandQuery("truck went dark")).toMatch(/offline/);
    expect(expandQuery("our callbacks fail")).toMatch(/webhook/);
    expect(expandQuery("a court order arrived")).toMatch(/subpoena/);
    expect(expandQuery("court")).toBe("court");
    expect(expandQuery("nothing relevant here")).toBe("nothing relevant here");
  });
  it("lets the vocab ranker find an article the keyword ranker misses", () => {
    expect(rankWith("keyword", corpus, "callback failing", 3)).toEqual([]);
    expect(rankWith("vocab", corpus, "callback failing", 3)[0]!.ArticleNumber).toBe("KB-A");
  });
  it("is the default ranker for rankArticles", () => {
    expect(rankArticles(corpus, "callback failing", 3)[0]!.ArticleNumber).toBe("KB-A");
    expect(rankArticles(corpus, "callback failing", 3, { ranker: "keyword" })).toEqual([]);
  });
});

describe("--ranker keyword", () => {
  it("reproduces the committed dev baseline", async () => {
    const baseline = JSON.parse(readFileSync(join(RETRIEVAL_DIR, "..", "results", "2026-11-08-retrieval-dev-baseline.json"), "utf8"));
    const r = await runRetrieval({ split: "dev", model: new ScriptedCaseModel(), ranker: "keyword" });
    expect(r.withArticles).toEqual(baseline.withArticles);
    expect(r.bySource).toEqual(baseline.bySource);
    expect(r.noArticle).toEqual(baseline.noArticle);
    expect(r.misses).toEqual(baseline.misses);
    expect(r.items.map((i) => [i.id, i.ranked])).toEqual(baseline.items.map((i: { id: string; ranked: string[] }) => [i.id, i.ranked]));
  }, 60_000);
});
