# Retrieval rankers, dev split

Scripted model, fixture org, k = 3, dev split only (the held-out split was not used for this table). Each ranker has a full report in this folder: `evals/results/2026-11-08-retrieval-dev-<ranker>.md`. The `keyword` row reproduces `2026-11-08-retrieval-dev-baseline.md` exactly.

| Ranker | Items | N | Recall@1 | Recall@3 | MRR | Reply names an expected article |
| --- | --- | --- | --- | --- | --- | --- |
| keyword | all | 54 | 51.9% | 68.5% | 0.626 | 22/54 |
| keyword | fixture | 27 | 81.5% | 92.6% | 0.873 | 16/27 |
| keyword | model-drafted | 27 | 22.2% | 44.4% | 0.379 | 6/27 |
| bm25 | all | 54 | 59.3% | 75.9% | 0.686 | 24/54 |
| bm25 | fixture | 27 | 88.9% | 96.3% | 0.920 | 16/27 |
| bm25 | model-drafted | 27 | 29.6% | 55.6% | 0.452 | 8/27 |
| vocab | all | 54 | 79.6% | 90.7% | 0.855 | 34/54 |
| vocab | fixture | 27 | 85.2% | 92.6% | 0.898 | 16/27 |
| vocab | model-drafted | 27 | 74.1% | 88.9% | 0.812 | 18/27 |
| bm25+vocab | all | 54 | 75.9% | 88.9% | 0.830 | 32/54 |
| bm25+vocab | fixture | 27 | 88.9% | 96.3% | 0.920 | 16/27 |
| bm25+vocab | model-drafted | 27 | 63.0% | 81.5% | 0.741 | 16/27 |

Spurious attach on the 14 dev items with no applicable article (not targeted by this change): keyword 14/14, bm25 14/14, vocab 14/14, bm25+vocab 14/14.

## Default

The default is `vocab`: the original keyword scorer run over the query plus the support vocabulary expansion (`src/salesforce/vocabulary.ts`). It has the highest dev recall@3 on all items with articles (90.7%, against 68.5% for keyword) and keeps fixture-wording recall@3 at 92.6%, which meets the constraint of not falling below the baseline. `bm25+vocab` scored 88.9% overall and 96.3% on fixture wording, so it is close behind; `bm25` alone helps little (75.9%) because the gap is vocabulary, not term weighting.

The vocabulary has 45 entries: 31 written from reading the articles before looking at any dev miss, and 14 written with the dev misses in view (four of them, "court order", "ping", "wiped" and "dark", match wording in dev items; "too many" and "litres" are not in the articles, so they are counted with the 14). So the dev numbers for `vocab` and `bm25+vocab` are optimistic. The held-out split is the check on overfitting. It was scored once, on frozen commit be8f96b (a branch commit; the retrieval code is identical on main at f3563b0), after this table was final: see `evals/results/2026-11-08-retrieval-heldout-*.md`.

Choose a ranker with `casepilot eval-retrieval --ranker keyword|bm25|vocab|bm25+vocab`.
