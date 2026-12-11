"""Assign consecutive rolling exports to minimize peak, then total, source bytes."""
import argparse
from bisect import bisect_right
from collections import deque
from itertools import accumulate
import json
from pathlib import Path


def plan(sizes, width, workers):
    if not isinstance(sizes, list) or any(type(x) is not int or x < 0 for x in sizes):
        raise ValueError("Expected a JSON array of nonnegative integer payload sizes")
    if width < 1 or workers < 1:
        raise ValueError("Window and workers must be positive")
    n = max(0, len(sizes) - width + 1)
    k = min(workers, n)
    prefix = [0, *accumulate(sizes)]
    groups = []
    if not n:
        return {"windows": 0, "peakBytes": 0, "totalBytes": 0, "assignments": groups}

    def fits(cap):
        start = 0
        for _ in range(k):
            last = bisect_right(prefix, prefix[start] + cap) - 1
            end = last - width + 1
            if end <= start:
                return False
            if end == n:
                return True
            start = end
        return False

    low = max(prefix[i+width] - prefix[i] for i in range(n))
    high = prefix[-1]
    while low < high:
        mid = (low+high)//2
        if fits(mid):
            high = mid
        else:
            low = mid+1

    # At a fixed end, every feasible start adds the same right prefix.
    # Keep candidate starts ordered by their remaining contribution to total cost.
    previous = {0: 0}
    parents = []
    for worker in range(k):
        candidates = deque()
        current = {}
        cuts = {}
        for end in range(worker+1, n-(k-worker-1)+1):
            start = end-1
            if start in previous:
                score = previous[start] - prefix[start]
                while candidates and candidates[-1][1] >= score:
                    candidates.pop()
                candidates.append((start, score))
            right = prefix[end+width-1]
            while candidates and right-prefix[candidates[0][0]] > low:
                candidates.popleft()
            if candidates:
                cuts[end], score = candidates[0]
                current[end] = right+score
        parents.append(cuts)
        previous = current

    end = n
    for cuts in reversed(parents):
        start = cuts[end]
        size = prefix[end+width-1] - prefix[start]
        groups.append({"start": start, "end": end, "sourceBytes": size})
        end = start
    groups.reverse()
    return {"windows": n, "peakBytes": low, "totalBytes": previous[n], "assignments": groups}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sizes", type=Path)
    parser.add_argument("--window", required=True, type=int)
    parser.add_argument("--workers", required=True, type=int)
    args = parser.parse_args()
    try:
        result = plan(json.loads(args.sizes.read_text(encoding="utf-8-sig")), args.window, args.workers)
    except (ValueError, OSError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
