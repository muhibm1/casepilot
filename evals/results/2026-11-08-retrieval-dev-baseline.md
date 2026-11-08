# CasePilot retrieval eval: dev

scripted model, fixture org, current keyword ranker. Run started 2026-11-08T01:22:55.079Z. k = 3.

| Items | N | Recall@1 | Recall@3 | MRR | Reply names an expected article |
| --- | --- | --- | --- | --- | --- |
| All with articles | 54 | 51.9% | 68.5% | 0.626 | 22/54 |
| fixture | 27 | 81.5% | 92.6% | 0.873 | 16/27 |
| model-drafted | 27 | 22.2% | 44.4% | 0.379 | 6/27 |

Items with no applicable article: 14. Spurious attach (any article in the top 3): 14/14.

Recall counts a hit when any expected article is ranked. Recall@3 is what the agent sees. The answer column runs the scripted model through runCase (nothing approved) and counts replies whose text names an expected article number.

## Misses (17)

| Item | Source | Expected | Top 3 | Subject |
| --- | --- | --- | --- | --- |
| 00001003-v1 | model-drafted | KB-002 | KB-008, KB-004, KB-005 | Lorry 14 gone dark |
| 00001007-v1 | model-drafted | KB-006 | KB-001, KB-010, KB-002 | Ping from the transfer station |
| 00001008-v1 | model-drafted | KB-007 | KB-004, KB-002, KB-010 | Ending our contract |
| 00001021-v1 | model-drafted | KB-002 | none | Van 3 gone from map |
| 00001028-v1 | model-drafted | KB-004 | KB-002, KB-009, KB-010 | Red banner on our account |
| 00001031-v1 | model-drafted | KB-011 | KB-008, KB-005, KB-003 | Driver upset about being tracked |
| 00001032-v1 | model-drafted | KB-012 | KB-001, KB-003, KB-010 | Litres figure doesn't match |
| 00001033-v1 | model-drafted | KB-004, KB-011 | KB-003, KB-002, KB-009 | Outage on Oct 29 |
| 00001036 | fixture | KB-011 | KB-002, KB-008, KB-010 | Subpoena: preserve all location records for vehicle HL-2231 |
| 00001036-v1 | model-drafted | KB-011 | KB-002, KB-004, KB-007 | Court order for one vehicle |
| 00001038-v1 | model-drafted | KB-002 | KB-010, KB-008, KB-006 | Truck 14 still dark |
| 00001041-v1 | model-drafted | KB-004 | KB-002, KB-001, KB-005 | Count looks wrong |
| 00001042-v1 | model-drafted | KB-004 | KB-010, KB-001, KB-003 | Extra charge |
| 00001043 | fixture | KB-004 | KB-011, KB-002, KB-007 | Cobro duplicado en la factura de octubre |
| 00001043-v1 | model-drafted | KB-004 | KB-007, KB-011, KB-002 | Cargo repetido |
| 00001046-v1 | model-drafted | KB-011 | KB-001, KB-002, KB-005 | Parent wants child's records wiped |
| 00001050-v1 | model-drafted | KB-009 | KB-010, KB-001, KB-004 | Callbacks failing since address change |
