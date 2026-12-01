"""Survey rule-specific labels and shared fixtures in a W3C ACT testcases.json."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path


def survey(manifest):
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
        "rows": len(rows),
        "rules": len(rules),
        "fixtures": len(fixtures),
        "sharedFixtures": sum(len(labels) > 1 for labels in fixtures.values()),
        "mixedOutcomeFixtures": len(mixed),
        "rowsWithMixedOutcomeFixtures": sum(map(len, mixed)),
        "outcomes": dict(Counter(row["expected"] for row in rows)),
        "byRule": dict(sorted(rules.items())),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    print(json.dumps(survey(json.loads(args.manifest.read_text(encoding="utf-8"))), indent=2))
