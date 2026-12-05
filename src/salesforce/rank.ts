import type { KnowledgeArticle } from "../types.js";
import { VOCABULARY } from "./vocabulary.js";

/** keyword is the original ranker, unchanged; bm25 and vocab are the alternatives measured in evals/retrieval/RESULTS.md. */
export type Ranker = "keyword" | "bm25" | "vocab" | "bm25+vocab";
export const RANKERS: readonly Ranker[] = ["keyword", "bm25", "vocab", "bm25+vocab"];

const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "for", "in", "on", "is", "are", "our", "we", "my", "it", "this", "that", "with", "from", "not", "can", "you", "your", "since", "all", "please", "have", "has", "be", "us", "at", "by", "as", "do", "does", "did", "what", "how", "when"]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, ""))
    .filter((w) => w.length > 1 && !STOP.has(w));
}

/** A light English suffix stemmer: plural, -ing, -ed and a trailing e. Numbers and short words are left alone. */
export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length <= 3 || /^\d/.test(w)) return w;
  if (w.endsWith("ies") && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith("sses")) w = w.slice(0, -2);
  else if (/(x|z|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith("s") && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  if (w.endsWith("ing") && w.length - 3 >= 3) w = undouble(w.slice(0, -3));
  else if (w.endsWith("ed") && w.length - 2 >= 3) w = undouble(w.slice(0, -2));
  if (w.endsWith("e") && w.length > 3) w = w.slice(0, -1);
  return w;
}

function undouble(w: string): string {
  return /([^aeiouls])\1$/.test(w) ? w.slice(0, -1) : w;
}

function stems(text: string): string[] {
  return tokenize(text).map(stem);
}

const PHRASES = Object.entries(VOCABULARY).map(([key, to]) => ({ phrase: key, key: key.split(/\s+/).map(stem), to }));

/** The query plus the knowledge-base words for any vocabulary entry it triggers. Matching is on stems; phrases need adjacent words. */
export function expandQuery(query: string): string {
  const q = stems(query);
  const raw = ` ${query.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const extra: string[] = [];
  for (const { phrase, key, to } of PHRASES) {
    // A phrase can hold a stop word ("not reporting") that tokenizing drops, so phrases also match on the raw words.
    const hit = key.length === 1 ? q.includes(key[0]!) : q.some((_, i) => key.every((k, j) => q[i + j] === k)) || raw.includes(` ${phrase} `);
    if (hit) for (const t of to) if (!extra.includes(t)) extra.push(t);
  }
  return extra.length ? `${query} ${extra.join(" ")}` : query;
}

function keywordRank(articles: KnowledgeArticle[], query: string): Array<{ a: KnowledgeArticle; score: number }> {
  const terms = tokenize(query);
  return articles.map((a) => {
    const title = tokenize(a.Title);
    const tags = a.Tags.map((t) => t.toLowerCase());
    const body = tokenize(`${a.Summary} ${a.Body}`);
    let score = 0;
    for (const t of terms) {
      if (tags.some((g) => g === t || g.includes(t))) score += 4;
      if (title.includes(t)) score += 3;
      if (body.includes(t)) score += 1;
    }
    return { a, score };
  });
}

const K1 = 1.2;
const B = 0.75;
/** Tags and title stay ahead of the summary and body. */
const FIELD_WEIGHT = { tags: 4, title: 3, summary: 1.5, body: 1 } as const;
type Field = keyof typeof FIELD_WEIGHT;

function bm25Rank(articles: KnowledgeArticle[], query: string): Array<{ a: KnowledgeArticle; score: number }> {
  const fields = articles.map((a) => ({
    tags: a.Tags.flatMap(stems),
    title: stems(a.Title),
    summary: stems(a.Summary),
    body: a.Body === a.Summary ? [] : stems(a.Body),
  }));
  const names = Object.keys(FIELD_WEIGHT) as Field[];
  const avg = Object.fromEntries(names.map((f) => [f, fields.reduce((s, d) => s + d[f].length, 0) / Math.max(1, articles.length) || 1])) as Record<Field, number>;
  const df = new Map<string, number>();
  for (const d of fields) for (const t of new Set(names.flatMap((f) => d[f]))) df.set(t, (df.get(t) ?? 0) + 1);
  const n = articles.length;
  const q = new Map<string, number>();
  for (const t of stems(query)) q.set(t, (q.get(t) ?? 0) + 1);
  return articles.map((a, i) => {
    let score = 0;
    for (const [t, qtf] of q) {
      const dft = df.get(t);
      if (!dft) continue;
      let tf = 0;
      for (const f of names) {
        const count = fields[i]![f].filter((x) => x === t).length;
        if (count) tf += (FIELD_WEIGHT[f] * count) / (1 - B + (B * fields[i]![f].length) / avg[f]);
      }
      if (tf === 0) continue;
      const idf = Math.log(1 + (n - dft + 0.5) / (dft + 0.5));
      score += qtf * idf * (tf / (K1 + tf));
    }
    return { a, score };
  });
}

export function rankWith(ranker: Ranker, articles: KnowledgeArticle[], query: string, limit: number): KnowledgeArticle[] {
  const q = ranker === "vocab" || ranker === "bm25+vocab" ? expandQuery(query) : query;
  if (tokenize(q).length === 0) return articles.slice(0, limit);
  const scored = ranker === "keyword" || ranker === "vocab" ? keywordRank(articles, q) : bm25Rank(articles, q);
  return scored
    .filter((s) => s.score > 0)
    .sort((x, y) => y.score - x.score || x.a.ArticleNumber.localeCompare(y.a.ArticleNumber))
    .slice(0, limit)
    .map((s) => s.a);
}
