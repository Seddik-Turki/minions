"""Replay with Python 3 and the CSV linked in the frozen receipt."""
import csv
import json
import re
import sys
from collections import Counter
from pathlib import Path

def normalized(row):
    return re.sub(r"-?\d+(?:\.\d+)?", "#", row["Content"])


def normalized_sizes(row):
    return re.sub(r"# (?:B|KB|MB|GB)\b", "# SIZE", normalized(row))


def pairs(counts):
    return sum(n * (n - 1) // 2 for n in counts.values())


def score(rows, predicted):
    gold = [row["EventId"] for row in rows]
    tp = pairs(Counter(zip(gold, predicted)))
    return {"correct_pairs": tp, "wrong_merges": pairs(Counter(predicted)) - tp,
            "missed_pairs": pairs(Counter(gold)) - tp}


def score_collection(directory):
    """Evaluate the two fixed rules separately on every labeled 2k system."""
    reports = {}
    for path in sorted(directory.glob("*_2k.log_structured.csv")):
        system = path.name.split("_2k.", 1)[0]
        with path.open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.DictReader(stream))
        if len(rows) != 2000 or any(not r.get("EventId") or r.get("Content") is None for r in rows):
            raise ValueError(f"Unexpected labeled corpus: {system}")
        reports[system] = {name: score(rows, list(map(rule, rows))) for name, rule in
                           [("numbers", normalized), ("sizes", normalized_sizes)]}
    if not reports:
        raise ValueError("No labeled *2k.log_structured.csv files found")
    print(json.dumps(reports, indent=2))


def replay_spark(path):
    receipt = json.loads((Path(__file__).parent / "receipts/spark-event-groups.json").read_text())
    with open(path, newline="", encoding="utf-8-sig") as stream:
        all_rows = list(csv.DictReader(stream))
    by_id = {int(row["LineId"]): row for row in all_rows}
    sample = [by_id[i] for i in receipt["sampleLineIds"]]

    groups = json.loads(receipt["answer"].removeprefix("```json").removesuffix("```").strip())
    indices = [i for group in groups for i in group]
    if sorted(indices) != list(range(1, len(sample) + 1)):
        raise ValueError("Worker output must assign every sampled record exactly once")
    membership = {i: group_id for group_id, group in enumerate(groups) for i in group}
    for label, rows, predictions in [
        ("worker sample", sample, [membership[i + 1] for i in range(len(sample))]),
        ("local sample", sample, list(map(normalized, sample))),
        ("local sample with size units", sample, list(map(normalized_sizes, sample))),
        ("local full corpus with size units", all_rows, list(map(normalized_sizes, all_rows))),
        ("local full corpus", all_rows, list(map(normalized, all_rows))),
    ]:
        print(label, len(rows), score(rows, predictions))


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--collection":
        score_collection(Path(sys.argv[2]))
    elif len(sys.argv) == 2:
        replay_spark(sys.argv[1])
    else:
        sys.exit("Usage: score-log-groups.py SPARK_CSV | --collection DIRECTORY")
