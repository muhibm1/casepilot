Held-out split, scored once on the frozen commit be8f96b (a branch commit; the retrieval code is identical on main at f3563b0) (heldout.jsonl hash checked against heldout.sha256), all four rankers in one run. No change was made after it.

# CasePilot retrieval eval: heldout

scripted model, fixture org, ranker bm25. Run started 2026-11-08T01:31:38.819Z. k = 3.

| Items | N | Recall@1 | Recall@3 | MRR | Reply names an expected article |
| --- | --- | --- | --- | --- | --- |
| All with articles | 18 | 66.7% | 83.3% | 0.759 | 12/18 |
| fixture | 9 | 88.9% | 100.0% | 0.944 | 8/9 |
| model-drafted | 9 | 44.4% | 66.7% | 0.574 | 4/9 |

Items with no applicable article: 2. Spurious attach (any article in the top 3): 2/2.

Recall counts a hit when any expected article is ranked. Recall@3 is what the agent sees. The answer column runs the scripted model through runCase (nothing approved) and counts replies whose text names an expected article number.

## Misses (3)

| Item | Source | Expected | Top 3 | Subject |
| --- | --- | --- | --- | --- |
| 00001011-v1 | model-drafted | KB-012 | KB-011 | Split by person please |
| 00001037-v1 | model-drafted | KB-001 | KB-009, KB-010, KB-002 | Can't get in |
| 00001052-v1 | model-drafted | KB-006 | KB-012, KB-007, KB-003 | Ping still behind |
