"""Measure ordered-ID comparisons on the pinned NYC flights export."""
import argparse
import csv
import hashlib
import json
from collections import defaultdict
from datetime import datetime
from pathlib import Path


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def digest(value):
    return hashlib.sha256(encode(value)).hexdigest()


def load_orders(path):
    records = defaultdict(list)
    with path.open(encoding="utf-8", newline="") as source:
        for row in csv.DictReader(source):
            if not all(row[key] for key in ("tailnum", "dep_time", "dep_delay")):
                continue
            hour = datetime.fromisoformat(row["time_hour"].replace("Z", "+00:00"))
            scheduled = int(hour.timestamp()) // 60 + int(row["minute"])
            records[row["tailnum"]].append((int(row["rownames"]), scheduled, scheduled + int(row["dep_delay"])))
    return [
        {tail: [row[0] for row in sorted(rows, key=lambda row: (row[column], row[0]))]
         for tail, rows in records.items()}
        for column in (1, 2)
    ]


def compare(before, after, group_size):
    tails = sorted(before)
    if before.keys() != after.keys():
        raise ValueError("This replay requires the same aircraft on both sides")
    groups = [tails[start:start + group_size] for start in range(0, len(tails), group_size)]
    manifests = [{tail: digest(side[tail]) for tail in tails} for side in (before, after)]

    def rows(side, keys):
        return [[tail, side[tail]] for tail in keys]

    # Each side returns one compact JSON array per stage. Group keys are the first tail.
    roots = [[[group[0], digest(rows(manifest, group))] for group in groups] for manifest in manifests]
    changed_groups = [group for group, left, right in zip(groups, *roots) if left != right]
    opened = [tail for group in changed_groups for tail in group]
    changed = [tail for tail in opened if manifests[0][tail] != manifests[1][tail]]
    assert changed == [tail for tail in tails if before[tail] != after[tail]]
    full = sum(len(encode(rows(side, tails))) for side in (before, after))
    detail = sum(len(encode(rows(side, changed))) for side in (before, after)) if changed else 0
    flat = sum(len(encode(rows(manifest, tails))) for manifest in manifests)
    root_bytes = sum(len(encode(packet)) for packet in roots)
    leaf_bytes = sum(len(encode(rows(manifest, opened))) for manifest in manifests) if opened else 0
    return {"groupSize": group_size, "aircraft": len(tails), "groups": len(groups),
            "changedGroups": len(changed_groups), "openedAircraft": len(opened),
            "changedAircraft": changed, "fullBytes": full, "flatDigestBytes": flat,
            "groupDigestBytes": root_bytes, "openedDigestBytes": leaf_bytes, "detailBytes": detail,
            "flatWithDetailsBytes": flat + detail, "groupedWithDetailsBytes": root_bytes + leaf_bytes + detail}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    parser.add_argument("--group-size", type=int, default=32)
    args = parser.parse_args()
    if args.group_size < 1:
        parser.error("--group-size must be positive")
    if hashlib.sha256(args.flights.read_bytes()).hexdigest() != "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42":
        parser.error("Expected the pinned flights CSV")
    before, after = load_orders(args.flights)
    print(json.dumps(compare(before, after, args.group_size), indent=2))


if __name__ == "__main__":
    main()
