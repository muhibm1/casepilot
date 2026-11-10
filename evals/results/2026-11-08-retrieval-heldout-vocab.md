Held-out split, scored once on the frozen commit be8f96b (a branch commit; the retrieval code is identical on main at f3563b0) (heldout.jsonl hash checked against heldout.sha256), all four rankers in one run. No change was made after it.

# CasePilot retrieval eval: heldout

scripted model, fixture org, ranker vocab. Run started 2026-11-08T01:31:39.357Z. k = 3.

| Items | N | Recall@1 | Recall@3 | MRR | Reply names an expected article |
| --- | --- | --- | --- | --- | --- |
| All with articles | 18 | 83.3% | 88.9% | 0.861 | 15/18 |
| fixture | 9 | 100.0% | 100.0% | 1.000 | 9/9 |
| model-drafted | 9 | 66.7% | 77.8% | 0.722 | 6/9 |

Items with no applicable article: 2. Spurious attach (any article in the top 3): 2/2.

Recall counts a hit when any expected article is ranked. Recall@3 is what the agent sees. The answer column runs the scripted model through runCase (nothing approved) and counts replies whose text names an expected article number.

## Misses (2)

| Item | Source | Expected | Top 3 | Subject |
| --- | --- | --- | --- | --- |
| 00001011-v1 | model-drafted | KB-012 | KB-001, KB-011 | Split by person please |
| 00001037-v1 | model-drafted | KB-001 | KB-011, KB-002, KB-006 | Can't get in |
