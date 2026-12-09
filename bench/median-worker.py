"""Build an exact median worker reply from integer [value, frequency] rows."""
import argparse
import json
import sys
from bisect import bisect_right
from collections import Counter
from itertools import accumulate
from pathlib import Path


def histogram(rows, *, allow_empty=False):
    if not isinstance(rows, list):
        raise ValueError("expected an array of [value, frequency] rows")
    counts = Counter()
    for i, row in enumerate(rows, 1):
        if (not isinstance(row, list) or len(row) != 2
                or any(type(field) is not int for field in row) or row[1] <= 0):
            raise ValueError(f"row {i}: expected an integer value and positive integer frequency")
        counts[row[0]] += row[1]
    if not counts and not allow_empty:
        raise ValueError("at least one observation is required")
    return counts


def values_at_ranks(counts, ranks):
    # Ranks are one-based. An out-of-range position has no observed value.
    values = [None] * len(ranks)
    seen = 0
    for value, count in sorted(counts.items()):
        for i, rank in enumerate(ranks):
            if seen < rank <= seen + count:
                values[i] = value
        seen += count
        if seen >= max(ranks):
            break
    return values


def central_values(counts):
    total = counts.total()
    return values_at_ranks(counts, ((total + 1) // 2, total // 2 + 1))


def percentile_bounds(counts, percent, missing):
    if not 1 <= percent <= 100 or missing < 0:
        raise ValueError("expected a percentile from 1 to 100 and a nonnegative missing count")
    total = counts.total() + missing
    if not total:
        raise ValueError("at least one observed or missing value is required")
    rank = (percent * total + 99) // 100
    low, high = values_at_ranks(counts, (rank - missing, rank))
    return {"rank": rank, "lower": low, "upper": high}


def cumulative_counts(counts, thresholds):
    values = sorted(counts)
    prefix = list(accumulate((counts[value] for value in values), initial=0))
    return [prefix[bisect_right(values, cut)] for cut in thresholds]


def window_reply(counts, low, high):
    if low > high:
        raise ValueError("window lower endpoint exceeds upper endpoint")
    return [sum(n for v, n in counts.items() if v < low),
            sorted((v, n) for v, n in counts.items() if low <= v <= high),
            sum(n for v, n in counts.items() if v > high)]


def merge_replies(replies, low, high):
    if low > high:
        raise ValueError("window lower endpoint exceeds upper endpoint")
    if not isinstance(replies, list) or not replies:
        raise ValueError("expected a nonempty array of worker replies")
    pooled = Counter()
    for i, reply in enumerate(replies, 1):
        if not isinstance(reply, list) or len(reply) != 3:
            raise ValueError(f"reply {i}: expected [below, frequencies, above]")
        below, rows, above = reply
        if any(type(n) is not int or n < 0 for n in (below, above)):
            raise ValueError(f"reply {i}: expected nonnegative integer tail counts")
        inside = histogram(rows, allow_empty=True)
        if any(v < low or v > high for v in inside):
            raise ValueError(f"reply {i}: value outside requested window")
        if not inside and below == above == 0:
            raise ValueError(f"reply {i}: empty worker population")
        pooled.update(inside)
        # Keep out-of-window ranks distinguishable from real endpoint values.
        pooled[low - 1] += below
        pooled[high + 1] += above
    middle = central_values(pooled)
    if middle[0] < low or middle[1] > high:
        raise ValueError("window misses a central observation; request a wider window")
    return middle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", help="UTF-8 JSON frequency table or array of replies; use - for stdin")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--count-at-most", nargs="+", type=int, metavar="CUT",
                       help="return counts at or below each integer cut in request order")
    modes.add_argument("--percentile-summary", type=int, metavar="PERCENT",
                       help="return [observed count, nearest-rank percentile] for a nonempty worker")
    modes.add_argument("--percentile-bounds", nargs=2, type=int, metavar=("PERCENT", "MISSING"),
                       help="bound the nearest-rank percentile with unknown observations")
    modes.add_argument("--merge-window", nargs=2, type=int, metavar=("LOW", "HIGH"),
                       help="merge replies for this window and return both pooled central values")
    modes.add_argument("--window", nargs=2, type=int, metavar=("LOW", "HIGH"),
                        help="return the two tail counts and inclusive in-window frequencies")
    args = parser.parse_args()
    try:
        data = (sys.stdin.buffer.read() if args.file == "-" else Path(args.file).read_bytes())
        payload = json.loads(data.decode("utf-8-sig"))
        if args.percentile_bounds is not None:
            reply = percentile_bounds(histogram(payload, allow_empty=True), *args.percentile_bounds)
        elif args.count_at_most is not None:
            reply = cumulative_counts(histogram(payload, allow_empty=True), args.count_at_most)
        elif args.percentile_summary is not None:
            counts = histogram(payload)
            result = percentile_bounds(counts, args.percentile_summary, 0)
            reply = [counts.total(), result["lower"]]
        elif args.merge_window is not None:
            reply = merge_replies(payload, *args.merge_window)
        else:
            counts = histogram(payload)
            reply = central_values(counts) if args.window is None else window_reply(counts, *args.window)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Cannot build median reply: {error}\n")
    print(json.dumps(reply, separators=(",", ":")))


if __name__ == "__main__":
    main()
