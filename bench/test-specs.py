# Extracts each instance's image and official eval script from the SWE-bench 5 dataset (run in WSL venv).
import json, sys
from datasets import load_dataset
ids = {r["instance_id"] for r in json.load(open(sys.argv[1]))}
ds = load_dataset("SWE-bench/SWE-bench_Verified", split="test")
out = {}
for row in ds:
    if row["instance_id"] in ids:
        out[row["instance_id"]] = {"image": row["image"], "eval_script": row["eval_script"]}
json.dump(out, open(sys.argv[2], "w"), indent=2)
first = next(iter(out.values()))
print(first["image"])
print(first["eval_script"])
