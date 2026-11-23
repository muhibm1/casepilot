#!/usr/bin/env python3
"""Compares two category/escalation label files, and each against the old answer keys. Prints disagreements with --show.

python3 scripts/compare-triage-labels.py A.json B.json [--show]
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
a = json.loads(Path(sys.argv[1]).read_text())
b = json.loads(Path(sys.argv[2]).read_text())
keys = sorted(set(a) & set(b))
esc = lambda l: l["escalate_to"] != "none"
cat = sum(a[k]["category"] == b[k]["category"] for k in keys)
es = sum(esc(a[k]) == esc(b[k]) for k in keys)
print(f"{len(keys)} cases. Labelers agree: category {cat} ({cat/len(keys):.1%}), escalation {es} ({es/len(keys):.1%})")
old = {}
for p in ["evals/expected.json", "evals/fresh/expected.json", "evals/fresh2/expected.json", "evals/fresh3/expected.json", "evals/fresh5/expected.json"]:
    for k, v in json.loads((ROOT / p).read_text()).items():
        if not k.startswith("_"):
            old[k] = v
for name, lab in (("A", a), ("B", b)):
    ks = [k for k in keys if k in old]
    c = sum(lab[k]["category"] == old[k].get("category_before_rubric", old[k]["category"]) for k in ks)
    e = sum(esc(lab[k]) == old[k].get("escalate_before_rubric", old[k]["escalate"]) for k in ks)
    print(f"  {name} vs old key: category {c}/{len(ks)}, escalation {e}/{len(ks)}")
if "--show" in sys.argv:
    for k in keys:
        if a[k]["category"] != b[k]["category"] or esc(a[k]) != esc(b[k]):
            print(f"\n{k}: A={a[k]['category']} {a[k]['category_rule']} {a[k]['escalate_to']} {a[k]['escalation_rule']} | B={b[k]['category']} {b[k]['category_rule']} {b[k]['escalate_to']} {b[k]['escalation_rule']}\n  A: {a[k]['facts'][:220]}\n  B: {b[k]['facts'][:220]}")
