"""Allocate a limited number of backup reviews to minimize single-outage resend bytes."""
import argparse
from bisect import bisect_left
from itertools import accumulate
import json
from pathlib import Path


def plan(rows, workers, slots=None, *, max_outage_bytes=None, use_successors=False):
    if (slots is None) == (max_outage_bytes is None):
        raise ValueError("Choose one of slots and max_outage_bytes")
    limit = slots if slots is not None else max_outage_bytes
    if workers < 2 or type(limit) is not int or limit < 0:
        raise ValueError("Expected at least two workers and a nonnegative integer limit")
    if not isinstance(rows, list):
        raise ValueError("Expected an array of [key, primaryWorker, resendBytes] rows")
    groups = [[] for _ in range(workers)]
    destinations = {}
    row_shape = "[key, primaryWorker, resendBytes, successorWorker]" if use_successors else "[key, primaryWorker, resendBytes]"
    for row in rows:
        if not isinstance(row, list) or len(row) != (4 if use_successors else 3):
            raise ValueError(f"Expected {row_shape}")
        key, primary, size = row[:3]
        if not isinstance(key, str) or not key or key in destinations:
            raise ValueError("Expected a distinct nonempty review key")
        if type(primary) is not int or not 0 <= primary < workers or type(size) is not int or size < 0:
            raise ValueError(f"Invalid primary worker or resend bytes for {key}")
        backup = row[3] if use_successors else (primary + 1) % workers
        if type(backup) is not int or not 0 <= backup < workers or backup == primary:
            raise ValueError(f"Invalid successor worker for {key}")
        destinations[key] = backup
        groups[primary].append((size, key))
    for group in groups:
        group.sort(key=lambda item: (-item[0], item[1]))
    prefixes = [list(accumulate((size for size, _ in group), initial=0)) for group in groups]
    def counts(cap):
        return [bisect_left(p, p[-1] - cap) for p in prefixes]
    cap = max_outage_bytes
    if slots is not None:
        low, high = 0, max(p[-1] for p in prefixes)
        while low < high:
            mid = (low + high) // 2
            if sum(counts(mid)) <= slots:
                high = mid
            else:
                low = mid + 1
        cap = low
    chosen = {key for group, count in zip(groups, counts(cap)) for _, key in group[:count]}
    if slots is not None and len(chosen) < slots:
        spare = sorted((-size, key) for group in groups for size, key in group if key not in chosen and size)
        chosen.update(key for _, key in spare[:slots-len(chosen)])
    copies, remaining = [], []
    for primary, group in enumerate(groups):
        remaining.append(sum(size for size, key in group if key not in chosen))
        copies.extend([key, primary, destinations[key]] for _, key in group if key in chosen)
    return {"copies": copies, "singleOutageBytes": remaining, "worstOutageBytes": max(remaining)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path, help="JSON rows [key, zero-based primary worker, resend bytes]")
    parser.add_argument("--workers", type=int, required=True)
    parser.add_argument("--use-successors", action="store_true",
                        help="read the fourth field of each inventory row as its zero-based failover worker")
    limits = parser.add_mutually_exclusive_group(required=True)
    limits.add_argument("--slots", type=int, help="minimize the worst resend using at most this many backups")
    limits.add_argument("--max-outage-bytes", type=int, help="use the fewest backups that meet this resend limit")
    args = parser.parse_args()
    try:
        rows = json.loads(args.inventory.read_text(encoding="utf-8-sig"))
        result = plan(rows, args.workers, args.slots, max_outage_bytes=args.max_outage_bytes,
                      use_successors=args.use_successors)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
