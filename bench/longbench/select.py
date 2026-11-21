# Downloads LongBench v2 (THUDM) and writes a fixed subset to subset.jsonl (run with the WSL venv).
# Rule: the first questions by _id in each chosen domain with "medium" length (32K-128K words),
# 4 per domain, all difficulties. No answer-based filtering.
import json, collections
from datasets import load_dataset
ds = load_dataset("THUDM/LongBench-v2", split="train")
counts = collections.Counter((r["domain"], r["length"]) for r in ds)
for k, v in sorted(counts.items()):
    print(k, v)
domains = ["Code Repository Understanding", "Long Structured Data Understanding", "Single-Document QA"]
pick = []
for domain in domains:
    rows = sorted((r for r in ds if r["domain"] == domain and r["length"] == "medium"), key=lambda r: r["_id"])
    pick.extend(rows[:4])
with open("subset.jsonl", "w") as f:
    for r in pick:
        f.write(json.dumps(r) + "\n")
for r in pick:
    print(r["_id"], r["domain"], r["sub_domain"], r["difficulty"], len(r["context"]), "chars")
