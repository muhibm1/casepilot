# CasePilot retrieval eval: dev

scripted model, fixture org, ranker bm25. Run started 2026-11-08T01:30:13.734Z. k = 3.

| Items | N | Recall@1 | Recall@3 | MRR | Reply names an expected article |
| --- | --- | --- | --- | --- | --- |
| All with articles | 54 | 59.3% | 75.9% | 0.686 | 24/54 |
| fixture | 27 | 88.9% | 96.3% | 0.920 | 16/27 |
| model-drafted | 27 | 29.6% | 55.6% | 0.452 | 8/27 |

Items with no applicable article: 14. Spurious attach (any article in the top 3): 14/14.

Recall counts a hit when any expected article is ranked. Recall@3 is what the agent sees. The answer column runs the scripted model through runCase (nothing approved) and counts replies whose text names an expected article number.

## Misses (13)

| Item | Source | Expected | Top 3 | Subject |
| --- | --- | --- | --- | --- |
| 00001002-v1 | model-drafted | KB-001 | KB-002, KB-007, KB-003 | Can't get into my account |
| 00001003-v1 | model-drafted | KB-002 | KB-008, KB-005, KB-011 | Lorry 14 gone dark |
| 00001021-v1 | model-drafted | KB-002 | none | Van 3 gone from map |
| 00001028-v1 | model-drafted | KB-004 | KB-001, KB-007, KB-003 | Red banner on our account |
| 00001031-v1 | model-drafted | KB-011 | KB-008, KB-005, KB-003 | Driver upset about being tracked |
| 00001032-v1 | model-drafted | KB-012 | KB-001, KB-003, KB-011 | Litres figure doesn't match |
| 00001033-v1 | model-drafted | KB-004, KB-011 | KB-002, KB-009, KB-008 | Outage on Oct 29 |
| 00001036-v1 | model-drafted | KB-011 | KB-002, KB-003, KB-004 | Court order for one vehicle |
| 00001038-v1 | model-drafted | KB-002 | KB-008, KB-006, KB-001 | Truck 14 still dark |
| 00001041-v1 | model-drafted | KB-004 | KB-012, KB-002, KB-003 | Count looks wrong |
| 00001043 | fixture | KB-004 | none | Cobro duplicado en la factura de octubre |
| 00001043-v1 | model-drafted | KB-004 | none | Cargo repetido |
| 00001047-v1 | model-drafted | KB-002 | KB-008, KB-003, KB-009 | Truck 14 gone again |
