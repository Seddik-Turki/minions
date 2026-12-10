"""Replay the synthetic Actions matrix trial from its saved worker replies."""
import json
import re
import sys
from collections import Counter
from pathlib import Path


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def read_answer(worker):
    answer = worker["answer"].strip()
    blocks = re.findall(r"```json\s*(.*?)\s*```", answer, re.DOTALL)
    if len(blocks) > 1:
        raise ValueError("multiple JSON answers")
    return json.loads(blocks[0] if blocks else answer, object_pairs_hook=unique_keys)


def tally(rows):
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError("expected a list of job objects")
    return Counter(json.dumps(row, sort_keys=True) for row in rows)


def score(rows, expected):
    correct = sum((tally(rows) & tally(expected)).values())
    return {"correct": correct, "returned": len(rows), "expected": len(expected)}


def check(actual, expected, label):
    if actual != expected:
        raise ValueError(f"{label} differs from the receipt")


def replay(receipt):
    first = read_answer(receipt["first"])
    expected = receipt["expected"]
    check(set(first), set(expected), "initial case IDs")
    scores = {case: score(first[case], jobs) for case, jobs in expected.items()}
    check(scores, receipt["scores"], "initial scores")
    follow = score(read_answer(receipt["followUp"]), expected["D"])
    check(follow, receipt["followUpScore"], "full correction score")

    correction = receipt["targetedCorrection"]
    disputed = correction["input"]["disputed"]
    replacements = read_answer(correction["worker"])
    check(set(replacements), set(disputed), "replacement IDs")
    merged = list(first["D"])
    for job_id, previous in disputed.items():
        if not re.fullmatch(r"J[1-9][0-9]*", job_id):
            raise ValueError(f"invalid row ID {job_id!r}")
        index = int(job_id[1:]) - 1
        check(tally([merged[index]]), tally([previous]), job_id)
        merged[index] = replacements[job_id]
    check(tally(merged), tally(correction["merged"]), "recorded merged jobs")
    check(tally(merged), tally(expected["D"]), "expected merged jobs")
    print("Initial exact jobs:", sum(s["correct"] for s in scores.values()), "/", sum(map(len, expected.values())))
    print("Full correction:", follow["correct"], "/", follow["expected"])
    print("Bounded correction:", len(merged), "/", len(expected["D"]))


if __name__ == "__main__":
    default = Path(__file__).parent / "receipts" / "actions-matrix.json"
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else default
    replay(json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_keys))

