#!/usr/bin/env python3
"""Compares two priority label files (and optionally the old answer key). Prints agreement and the disagreements.

python3 scripts/compare-priority-labels.py A.json B.json [--old] [--show]
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
a = json.loads(Path(sys.argv[1]).read_text())
b = json.loads(Path(sys.argv[2]).read_text())
keys = sorted(set(a) & set(b))
agree = [k for k in keys if a[k]["priority"] == b[k]["priority"]]
print(f"{Path(sys.argv[1]).name} vs {Path(sys.argv[2]).name}: {len(agree)}/{len(keys)} = {len(agree)/len(keys):.1%}")
if "--old" in sys.argv:
    old = {}
    for p in ["evals/expected.json", "evals/fresh/expected.json", "evals/fresh2/expected.json", "evals/fresh3/expected.json"]:
        for k, v in json.loads((ROOT / p).read_text()).items():
            if not k.startswith("_"):
                old[k] = v["priority"]
    for name, lab in (("A", a), ("B", b)):
        ks = [k for k in keys if k in old]
        print(f"  {name} vs old key: {sum(lab[k]['priority'] == old[k] for k in ks)}/{len(ks)}")
if "--show" in sys.argv:
    for k in keys:
        if a[k]["priority"] != b[k]["priority"]:
            print(f"\n{k}: A={a[k]['priority']} ({a[k]['rule']}) B={b[k]['priority']} ({b[k]['rule']})\n  A: {a[k]['facts']}\n  B: {b[k]['facts']}")
