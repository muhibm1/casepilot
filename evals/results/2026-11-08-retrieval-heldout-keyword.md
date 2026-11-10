Held-out split, scored once on the frozen commit be8f96b (a branch commit; the retrieval code is identical on main at f3563b0) (heldout.jsonl hash checked against heldout.sha256), all four rankers in one run. No change was made after it.

# CasePilot retrieval eval: heldout

scripted model, fixture org, ranker keyword. Run started 2026-11-08T01:31:38.277Z. k = 3.

| Items | N | Recall@1 | Recall@3 | MRR | Reply names an expected article |
| --- | --- | --- | --- | --- | --- |
| All with articles | 18 | 66.7% | 66.7% | 0.686 | 12/18 |
| fixture | 9 | 88.9% | 88.9% | 0.889 | 8/9 |
| model-drafted | 9 | 44.4% | 44.4% | 0.483 | 4/9 |

Items with no applicable article: 2. Spurious attach (any article in the top 3): 2/2.

Recall counts a hit when any expected article is ranked. Recall@3 is what the agent sees. The answer column runs the scripted model through runCase (nothing approved) and counts replies whose text names an expected article number.

## Misses (6)

| Item | Source | Expected | Top 3 | Subject |
| --- | --- | --- | --- | --- |
| 00001009-v1 | model-drafted | KB-008 | KB-002, KB-006, KB-007 | Phones losing us |
| 00001011-v1 | model-drafted | KB-012 | KB-001, KB-011 | Split by person please |
| 00001037-v1 | model-drafted | KB-001 | KB-011, KB-002, KB-006 | Can't get in |
| 00001045 | fixture | KB-004 | KB-002, KB-010, KB-007 | Disputing October charges |
| 00001045-v1 | model-drafted | KB-004 | KB-008, KB-010, KB-002 | Contested October charges |
| 00001052-v1 | model-drafted | KB-006 | KB-010, KB-012, KB-002 | Ping still behind |
