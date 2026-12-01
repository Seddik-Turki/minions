"""Survey rule-specific labels and shared fixtures in a W3C ACT testcases.json."""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path


def split_overlap(rows, group_by_fixture, fold):
    """Hold out roughly one fifth by a deterministic hash, independent of row order."""
    development = set()
    held_out = []
    counts = defaultdict(Counter)
    for row in rows:
        fixture = row["testcaseId"]
        counts_for_rule = counts[row["ruleId"]]
        key = fixture if group_by_fixture else row["ruleId"] + "/" + fixture
        bucket = int.from_bytes(hashlib.sha256(key.encode("utf-8")).digest(), "big") % 5
        if bucket == fold:
            held_out.append(fixture)
            counts_for_rule[row["expected"]] += 1
        else:
            development.add(fixture)
    return {
        "heldOutRows": len(held_out),
        "heldOutByRule": {rule: dict(labels) for rule, labels in sorted(counts.items())},
        "sharedFixtureIds": len(set(held_out) & development),
        "heldOutRowsWithSeenFixture": sum(fixture in development for fixture in held_out),
    }


def survey(manifest, fold=0):
    rows = manifest["testcases"]
    if manifest["count"] != len(rows):
        raise ValueError("Manifest count differs from the number of cases")
    fixtures = defaultdict(list)
    rules = defaultdict(Counter)
    pairs = set()
    for row in rows:
        rule, fixture, outcome = row["ruleId"], row["testcaseId"], row["expected"]
        if (rule, fixture) in pairs:
            raise ValueError(f"Duplicate rule and fixture: {rule}, {fixture}")
        pairs.add((rule, fixture))
        fixtures[fixture].append(outcome)
        rules[rule][outcome] += 1
    mixed = [labels for labels in fixtures.values() if len(set(labels)) > 1]
    return {
        "heldOutFold": fold,
        "rows": len(rows),
        "rules": len(rules),
        "fixtures": len(fixtures),
        "sharedFixtures": sum(len(labels) > 1 for labels in fixtures.values()),
        "mixedOutcomeFixtures": len(mixed),
        "rowsWithMixedOutcomeFixtures": sum(map(len, mixed)),
        "outcomes": dict(Counter(row["expected"] for row in rows)),
        "splitByPair": split_overlap(rows, group_by_fixture=False, fold=fold),
        "splitByFixture": split_overlap(rows, group_by_fixture=True, fold=fold),
        "byRule": dict(sorted(rules.items())),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--fold", type=int, choices=range(5), default=0)
    args = parser.parse_args()
    print(json.dumps(survey(json.loads(args.manifest.read_text(encoding="utf-8")), args.fold), indent=2))
