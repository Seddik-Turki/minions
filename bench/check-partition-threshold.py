"""Bound a total match count using known partition sizes and exact worker replies."""

import argparse
import json
from pathlib import Path


def read_pairs(path):
    packet = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(packet, list):
        raise ValueError(f"{path}: expected a JSON array of [partition ID, count] pairs")
    for row, pair in enumerate(packet, 1):
        if not isinstance(pair, list) or len(pair) != 2:
            raise ValueError(f"{path}: expected [partition ID, count] at item {row}")
        key, count = pair
        if not isinstance(key, str) or not key.strip() or type(count) is not int or count < 0:
            raise ValueError(f"{path}: invalid partition ID or nonnegative integer count at item {row}")
        yield key, count


def decide(roster, replies, threshold):
    sizes = {}
    for key, size in roster:
        if key in sizes:
            raise ValueError(f"Repeated roster ID: {key!r}")
        sizes[key] = size
    received = {}
    for key, count in replies:
        if key not in sizes or count > sizes[key]:
            raise ValueError(f"Unknown partition or count above its size: {key!r}")
        if key in received and received[key] != count:
            raise ValueError(f"Conflicting counts for {key!r}")
        received[key] = count

    pending = [key for key, size in sizes.items() if size and key not in received]
    lower = sum(received.values())
    upper = lower + sum(sizes[key] for key in pending)
    verdict = "unresolved"
    if lower >= threshold:
        verdict = "yes"
    elif upper < threshold:
        verdict = "no"
    result = dict(threshold=threshold, lower=lower, upper=upper, verdict=verdict, pending=pending)
    if verdict == "unresolved" and len(pending) == 1:
        result["lastWorkerQuestion"] = {"partition": pending[0], "atLeast": threshold - lower}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--threshold", required=True, type=int)
    parser.add_argument("roster", type=Path, help="JSON pairs of partition ID and maximum match count")
    parser.add_argument("replies", nargs="*", type=Path, help="JSON pairs of partition ID and exact match count")
    args = parser.parse_args()
    if args.threshold < 0:
        parser.error("--threshold must be nonnegative")
    try:
        replies = (pair for path in args.replies for pair in read_pairs(path))
        result = decide(read_pairs(args.roster), replies, args.threshold)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
