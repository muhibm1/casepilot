# CasePilot retrieval eval: dev

scripted model, fixture org, ranker vocab. Run started 2026-11-08T01:30:14.369Z. k = 3.

| Items | N | Recall@1 | Recall@3 | MRR | Reply names an expected article |
| --- | --- | --- | --- | --- | --- |
| All with articles | 54 | 79.6% | 90.7% | 0.855 | 34/54 |
| fixture | 27 | 85.2% | 92.6% | 0.898 | 16/27 |
| model-drafted | 27 | 74.1% | 88.9% | 0.812 | 18/27 |

Items with no applicable article: 14. Spurious attach (any article in the top 3): 14/14.

Recall counts a hit when any expected article is ranked. Recall@3 is what the agent sees. The answer column runs the scripted model through runCase (nothing approved) and counts replies whose text names an expected article number.

## Misses (5)

| Item | Source | Expected | Top 3 | Subject |
| --- | --- | --- | --- | --- |
| 00001001-v1 | model-drafted | KB-001 | KB-007, KB-004, KB-011 | Team can't get in |
| 00001036 | fixture | KB-011 | KB-002, KB-008, KB-010 | Subpoena: preserve all location records for vehicle HL-2231 |
| 00001041-v1 | model-drafted | KB-004 | KB-002, KB-001, KB-005 | Count looks wrong |
| 00001043 | fixture | KB-004 | KB-011, KB-002, KB-007 | Cobro duplicado en la factura de octubre |
| 00001043-v1 | model-drafted | KB-004 | KB-007, KB-011, KB-002 | Cargo repetido |
