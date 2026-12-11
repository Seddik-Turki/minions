"""Allocate a limited number of backup reviews to minimize single-outage resend bytes."""
import argparse
from bisect import bisect_left
from itertools import accumulate
import json
from pathlib import Path


def plan(rows, workers, slots):
    if workers < 2 or slots < 0:
        raise ValueError("Expected at least two workers and a nonnegative slot budget")
    if not isinstance(rows, list):
        raise ValueError("Expected an array of [key, primaryWorker, resendBytes] rows")
    groups = [[] for _ in range(workers)]
    keys = set()
    for row in rows:
        if not isinstance(row, list) or len(row) != 3:
            raise ValueError("Expected [key, primaryWorker, resendBytes]")
        key, primary, size = row
        if not isinstance(key, str) or not key or key in keys:
            raise ValueError("Expected a distinct nonempty review key")
        if type(primary) is not int or not 0 <= primary < workers or type(size) is not int or size < 0:
            raise ValueError(f"Invalid primary worker or resend bytes for {key}")
        keys.add(key)
        groups[primary].append((size, key))
    for group in groups:
        group.sort(key=lambda item: (-item[0], item[1]))
    prefixes = [list(accumulate((size for size, _ in group), initial=0)) for group in groups]
    def counts(cap):
        return [bisect_left(p, p[-1] - cap) for p in prefixes]
    low, high = 0, max(p[-1] for p in prefixes)
    while low < high:
        mid = (low + high) // 2
        if sum(counts(mid)) <= slots:
            high = mid
        else:
            low = mid + 1
    chosen = {key for group, count in zip(groups, counts(low)) for _, key in group[:count]}
    spare = sorted(((-size, key) for group in groups for size, key in group if key not in chosen and size))
    chosen.update(key for _, key in spare[:slots-len(chosen)])
    copies, remaining = [], []
    for primary, group in enumerate(groups):
        remaining.append(sum(size for size, key in group if key not in chosen))
        copies.extend([key, primary, (primary + 1) % workers] for _, key in group if key in chosen)
    return {"copies": copies, "singleOutageBytes": remaining, "worstOutageBytes": max(remaining)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path, help="JSON rows [key, zero-based primary worker, resend bytes]")
    parser.add_argument("--workers", type=int, required=True)
    parser.add_argument("--slots", type=int, required=True)
    args = parser.parse_args()
    try:
        rows = json.loads(args.inventory.read_text(encoding="utf-8-sig"))
        result = plan(rows, args.workers, args.slots)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
