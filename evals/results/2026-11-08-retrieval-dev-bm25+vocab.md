# CasePilot retrieval eval: dev

scripted model, fixture org, ranker bm25+vocab. Run started 2026-11-08T01:30:14.998Z. k = 3.

| Items | N | Recall@1 | Recall@3 | MRR | Reply names an expected article |
| --- | --- | --- | --- | --- | --- |
| All with articles | 54 | 75.9% | 88.9% | 0.830 | 32/54 |
| fixture | 27 | 88.9% | 96.3% | 0.920 | 16/27 |
| model-drafted | 27 | 63.0% | 81.5% | 0.741 | 16/27 |

Items with no applicable article: 14. Spurious attach (any article in the top 3): 14/14.

Recall counts a hit when any expected article is ranked. Recall@3 is what the agent sees. The answer column runs the scripted model through runCase (nothing approved) and counts replies whose text names an expected article number.

## Misses (6)

| Item | Source | Expected | Top 3 | Subject |
| --- | --- | --- | --- | --- |
| 00001001-v1 | model-drafted | KB-001 | KB-007, KB-011, KB-004 | Team can't get in |
| 00001002-v1 | model-drafted | KB-001 | KB-002, KB-007, KB-003 | Can't get into my account |
| 00001041-v1 | model-drafted | KB-004 | KB-012, KB-002, KB-003 | Count looks wrong |
| 00001043 | fixture | KB-004 | none | Cobro duplicado en la factura de octubre |
| 00001043-v1 | model-drafted | KB-004 | none | Cargo repetido |
| 00001047-v1 | model-drafted | KB-002 | KB-008, KB-003, KB-009 | Truck 14 gone again |
