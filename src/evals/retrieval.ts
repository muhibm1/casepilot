import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURE_DIR, REPO_ROOT } from "../salesforce/index.js";
import { FixtureClient, loadFixtureData } from "../salesforce/fixture.js";
import { ProposalStore } from "../proposals.js";
import { defaultPolicyPath, loadPolicy } from "../policy.js";
import { runCase } from "../agent/run.js";
import { knowledgeQuery } from "../agent/context.js";
import { DEFAULT_RANKER } from "../salesforce/client.js";
import type { Ranker } from "../salesforce/rank.js";
import type { CaseModel } from "../agent/model.js";

export type Split = "dev" | "heldout";

export interface GoldItem {
  id: string;
  case: string;
  subject: string;
  description: string;
  expected: string[];
  source: "fixture" | "model-drafted";
  note: string;
}

export const RETRIEVAL_DIR = join(REPO_ROOT, "evals", "retrieval");
const RANKED_LIMIT = 12;

export function goldPath(split: Split): string {
  return join(RETRIEVAL_DIR, `${split}.jsonl`);
}

export function loadGold(split: Split): GoldItem[] {
  return readFileSync(goldPath(split), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as GoldItem);
}

/** A case is held out iff the first hex char of sha256(case number) is 0 to 3. */
export function splitOf(caseNumber: string): Split {
  const c = createHash("sha256").update(caseNumber).digest("hex")[0]!;
  return "0123".includes(c) ? "heldout" : "dev";
}

export function heldoutHash(): string {
  return createHash("sha256").update(readFileSync(goldPath("heldout"))).digest("hex");
}

/** The pinned hash from heldout.sha256 (sha256sum format). */
export function pinnedHeldoutHash(): string {
  return readFileSync(join(RETRIEVAL_DIR, "heldout.sha256"), "utf8").trim().split(/\s+/)[0] ?? "";
}

/**
 * Null when the split may be scored. The held-out split is scored once per frozen version and never to
 * steer, so it needs an explicit --frozen and a file that still matches the pinned hash.
 */
export function splitGuard(split: Split, frozen: boolean): string | null {
  if (split !== "heldout") return null;
  if (!frozen) return "Refusing to score the held-out split without --frozen. It is scored once per frozen version, never to steer.";
  const actual = heldoutHash();
  const pinned = pinnedHeldoutHash();
  if (actual !== pinned) return `Refusing to score the held-out split: heldout.jsonl hash ${actual} does not match heldout.sha256 (${pinned}).`;
  return null;
}

export interface ItemResult {
  id: string;
  case: string;
  source: GoldItem["source"];
  expected: string[];
  ranked: string[];
  /** 1-based rank of the first expected article in the ranked list, or null. */
  rank: number | null;
  /** Reply text names an expected article number (items with articles only). */
  answerNamed: boolean;
  /** Top articles attached for an item that expects none. */
  spurious: boolean;
}

export interface Measure {
  items: number;
  recallAt1: number;
  recallAtK: number;
  mrr: number;
  answerNamed: number;
}

export interface RetrievalResult {
  split: Split;
  k: number;
  label: string;
  model: string;
  startedAt: string;
  finishedAt: string;
  withArticles: Measure;
  bySource: Record<string, Measure>;
  noArticle: { items: number; spuriousAttach: number };
  misses: Array<{ id: string; source: string; expected: string[]; top3: string[]; subject: string }>;
  items: ItemResult[];
  markdown: string;
}

function measure(rs: ItemResult[], k: number): Measure {
  const n = rs.length;
  const hits = (m: number) => rs.filter((r) => r.rank !== null && r.rank <= m).length;
  return {
    items: n,
    recallAt1: n ? hits(1) / n : 0,
    recallAtK: n ? hits(k) / n : 0,
    mrr: n ? rs.reduce((a, r) => a + (r.rank ? 1 / r.rank : 0), 0) / n : 0,
    answerNamed: rs.filter((r) => r.answerNamed).length,
  };
}

export interface RetrievalOptions {
  split: Split;
  k?: number;
  model: CaseModel;
  label?: string;
  items?: GoldItem[];
  /** Article ranker to score; the default ranker when omitted. */
  ranker?: Ranker | undefined;
}

/**
 * For each gold item: the source case with the item's subject and description, the agent's own query,
 * the ranker's full list (12 articles), and the scripted model's reply through runCase on a fresh store.
 * Nothing is approved. The ranker, query and prompts are measured as they are, not changed.
 */
export async function runRetrieval(opts: RetrievalOptions): Promise<RetrievalResult> {
  const k = opts.k ?? 3;
  const items = opts.items ?? loadGold(opts.split);
  const base = loadFixtureData(FIXTURE_DIR);
  const policy = loadPolicy(defaultPolicyPath(REPO_ROOT));
  const startedAt = new Date().toISOString();
  const results: ItemResult[] = [];
  const subjects = new Map<string, string>();
  for (const item of items) {
    subjects.set(item.id, item.subject);
    const data = { ...base, cases: base.cases.map((c) => (c.CaseNumber === item.case ? { ...c, Subject: item.subject, Description: item.description } : c)) };
    const sf = new FixtureClient(data);
    sf.ranker = opts.ranker;
    const c = await sf.getCaseByNumber(item.case);
    if (!c) throw new Error(`Gold item ${item.id}: no fixture case ${item.case}.`);
    const ranked = (await sf.searchKnowledge(knowledgeQuery(c), RANKED_LIMIT)).map((a) => a.ArticleNumber);
    const idx = ranked.findIndex((n) => item.expected.includes(n));
    const dir = mkdtempSync(join(tmpdir(), "casepilot-retrieval-"));
    let reply = "";
    try {
      const store = new ProposalStore(dir, policy, sf);
      reply = (await runCase(item.case, { sf, model: opts.model, store })).draft.reply;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    results.push({
      id: item.id,
      case: item.case,
      source: item.source,
      expected: item.expected,
      ranked,
      rank: idx < 0 ? null : idx + 1,
      answerNamed: item.expected.some((n) => reply.includes(n)),
      spurious: item.expected.length === 0 && ranked.slice(0, 3).length > 0,
    });
  }
  const finishedAt = new Date().toISOString();
  const withArt = results.filter((r) => r.expected.length > 0);
  const none = results.filter((r) => r.expected.length === 0);
  const bySource: Record<string, Measure> = {};
  for (const src of ["fixture", "model-drafted"]) {
    const rs = withArt.filter((r) => r.source === src);
    if (rs.length) bySource[src] = measure(rs, k);
  }
  const misses = withArt
    .filter((r) => r.rank === null || r.rank > k)
    .map((r) => ({ id: r.id, source: r.source, expected: r.expected, top3: r.ranked.slice(0, 3), subject: subjects.get(r.id) ?? "" }));
  const label = opts.label ?? `scripted model, fixture org, ranker ${opts.ranker ?? DEFAULT_RANKER}`;
  const out: RetrievalResult = {
    split: opts.split,
    k,
    label,
    model: opts.model.name,
    startedAt,
    finishedAt,
    withArticles: measure(withArt, k),
    bySource,
    noArticle: { items: none.length, spuriousAttach: none.filter((r) => r.spurious).length },
    misses,
    items: results,
    markdown: "",
  };
  out.markdown = renderRetrievalMarkdown(out);
  return out;
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

export function renderRetrievalMarkdown(r: RetrievalResult): string {
  const L: string[] = [];
  L.push(`# CasePilot retrieval eval: ${r.split}`, "", `${r.label}. Run started ${r.startedAt}. k = ${r.k}.`, "");
  L.push("| Items | N | Recall@1 | Recall@" + r.k + " | MRR | Reply names an expected article |", "| --- | --- | --- | --- | --- | --- |");
  const row = (name: string, m: Measure) => `| ${name} | ${m.items} | ${pct(m.recallAt1)} | ${pct(m.recallAtK)} | ${m.mrr.toFixed(3)} | ${m.answerNamed}/${m.items} |`;
  L.push(row("All with articles", r.withArticles));
  for (const [src, m] of Object.entries(r.bySource)) L.push(row(src, m));
  L.push("", `Items with no applicable article: ${r.noArticle.items}. Spurious attach (any article in the top 3): ${r.noArticle.spuriousAttach}/${r.noArticle.items}.`, "");
  L.push("Recall counts a hit when any expected article is ranked. Recall@3 is what the agent sees. The answer column runs the scripted model through runCase (nothing approved) and counts replies whose text names an expected article number.", "");
  L.push(`## Misses (${r.misses.length})`, "");
  if (r.misses.length) {
    L.push("| Item | Source | Expected | Top 3 | Subject |", "| --- | --- | --- | --- | --- |");
    for (const m of r.misses) L.push(`| ${m.id} | ${m.source} | ${m.expected.join(", ")} | ${m.top3.join(", ") || "none"} | ${m.subject} |`);
  } else L.push("None.");
  return L.join("\n");
}

/** Files are <date>-retrieval-<split>[-<name>].json and .md. */
export function writeRetrievalReport(r: RetrievalResult, outDir: string, name?: string): { json: string; markdown: string } {
  mkdirSync(outDir, { recursive: true });
  const stem = `${r.startedAt.slice(0, 10)}-retrieval-${r.split}${name ? `-${name}` : ""}`;
  const json = join(outDir, `${stem}.json`);
  const markdown = join(outDir, `${stem}.md`);
  writeFileSync(json, JSON.stringify({ ...r, markdown: undefined }, null, 2));
  writeFileSync(markdown, r.markdown + "\n");
  return { json, markdown };
}
