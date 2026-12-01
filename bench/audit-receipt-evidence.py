"""Inventory machine-readable evidence shapes without pooling unlike trials."""
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LABELS = {"passed": "PASS", "failed": "FAIL", "inapplicable": "INAPPLICABLE"}


def audit():
    files = sorted((ROOT / "bench/receipts").glob("*.json"))
    counts = Counter()
    for file in files:
        data = json.loads(file.read_bytes())
        if not isinstance(data, dict):
            continue
        runs = data.get("runs", [])
        if isinstance(runs, list):
            if any(isinstance(run, dict) and "verdict" in run for run in runs):
                counts["run-level verdict"] += 1
            if any(isinstance(run, dict) and isinstance(run.get("strict"), dict)
                   and isinstance(run["strict"].get("passed"), bool) for run in runs):
                counts["run-level strict.passed"] += 1
        if "verdict" in data:
            counts["top-level verdict"] += 1
        cases = data.get("cases")
        if not isinstance(cases, list) or not cases:
            continue
        if not all(isinstance(row, dict) and {"expected", "returned"} <= row.keys() for row in cases):
            continue
        counts["all cases have expected and returned"] += 1
        if not all(isinstance(row["expected"], str) and row["expected"] in LABELS
                   and row["returned"] in LABELS.values() for row in cases):
            continue
        table = Counter((LABELS[row["expected"]], row["returned"]) for row in cases)
        correct = sum(table[label, label] for label in LABELS.values())
        expected_fail = sum(n for (expected, _), n in table.items() if expected == "FAIL")
        print(f"{file.name}: {correct}/{len(cases)} correct; expected FAIL: "
              f"{table['FAIL', 'FAIL']} flagged, {table['FAIL', 'PASS']} passed, "
              f"{table['FAIL', 'INAPPLICABLE']} inapplicable ({expected_fail} total)")
    print(f"{len(files)} JSON files inspected")
    for shape, count in sorted(counts.items()):
        print(f"{count} {'file' if count == 1 else 'files'}: {shape}")


if __name__ == "__main__":
    audit()
