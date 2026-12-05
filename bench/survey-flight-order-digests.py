"""Measure ordered-ID comparisons on the pinned NYC flights export."""
import argparse
import csv
import hashlib
import json
import subprocess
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


def local_swap_rows(before, after):
    """Describe disjoint adjacent swaps of unique row IDs, or decline this format."""
    swaps = []
    for tail in sorted(before):
        source, target = before[tail], after[tail]
        if source == target:
            continue
        if len(source) != len(target) or len(set(source)) != len(source):
            return None
        rebuilt = source.copy()
        index = 0
        while index < len(source):
            if rebuilt[index] == target[index]:
                index += 1
                continue
            if index + 1 >= len(source) or rebuilt[index:index + 2][::-1] != target[index:index + 2]:
                return None
            left, right = rebuilt[index:index + 2]
            swaps.append([tail, left, right])
            rebuilt[index:index + 2] = [right, left]
            index += 2
        assert rebuilt == target
    return swaps


def compare(before, after, group_size, tokens=False):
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
    packets = {
        "full": [encode(rows(side, tails)) for side in (before, after)],
        "flatDigest": [encode(rows(manifest, tails)) for manifest in manifests],
        "groupDigest": [encode(packet) for packet in roots],
        "openedDigest": [encode(rows(manifest, opened)) for manifest in manifests] if opened else [],
        "detail": [encode(rows(side, changed)) for side in (before, after)] if changed else [],
    }
    swaps = local_swap_rows(before, after)
    if swaps is not None:
        packets["localSwaps"] = [encode(swaps)]
    result = {"localSwapCount": len(swaps) if swaps is not None else None, "groupSize": group_size, "aircraft": len(tails), "groups": len(groups),
              "changedGroups": len(changed_groups), "openedAircraft": len(opened),
              "changedAircraft": changed}

    def totals(sizes, unit):
        for stage, count in sizes.items():
            result[stage + unit] = count
        result["flatWithDetails" + unit] = sizes["flatDigest"] + sizes["detail"]
        result["groupedWithDetails" + unit] = sizes["groupDigest"] + sizes["openedDigest"] + sizes["detail"]

    totals({stage: sum(map(len, replies)) for stage, replies in packets.items()}, "Bytes")
    if tokens:
        # Tokenize each reply separately; the transport newline is not part of the reply.
        script = ("const enc=require('js-tiktoken').getEncoding('o200k_base');"
                  "const lines=require('node:fs').readFileSync(0,'utf8').split('\\n');"
                  "console.log(JSON.stringify(lines.map(line=>enc.encode(line).length)))")
        data = b"\n".join(reply for replies in packets.values() for reply in replies)
        counts = iter(json.loads(subprocess.check_output(["node", "-e", script], input=data)))
        totals({stage: sum(next(counts) for _ in replies) for stage, replies in packets.items()}, "Tokens")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    parser.add_argument("--group-size", type=int, default=32)
    parser.add_argument("--tokens", action="store_true", help="also measure each reply with js-tiktoken o200k_base")
    args = parser.parse_args()
    if args.group_size < 1:
        parser.error("--group-size must be positive")
    if hashlib.sha256(args.flights.read_bytes()).hexdigest() != "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42":
        parser.error("Expected the pinned flights CSV")
    before, after = load_orders(args.flights)
    print(json.dumps(compare(before, after, args.group_size, args.tokens), indent=2))


if __name__ == "__main__":
    main()
