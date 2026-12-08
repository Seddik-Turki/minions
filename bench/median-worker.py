"""Build an exact median worker reply from integer [value, frequency] rows."""
import argparse
import json
import sys
from collections import Counter
from pathlib import Path


def histogram(rows):
    if not isinstance(rows, list):
        raise ValueError("expected an array of [value, frequency] rows")
    counts = Counter()
    for i, row in enumerate(rows, 1):
        if (not isinstance(row, list) or len(row) != 2
                or any(type(field) is not int for field in row) or row[1] <= 0):
            raise ValueError(f"row {i}: expected an integer value and positive integer frequency")
        counts[row[0]] += row[1]
    if not counts:
        raise ValueError("at least one observation is required")
    return counts


def central_values(counts):
    total = counts.total()
    ranks = ((total - 1) // 2, total // 2)
    seen = 0
    middle = []
    for value, count in sorted(counts.items()):
        middle.extend(value for rank in ranks if seen <= rank < seen + count)
        seen += count
        if len(middle) == 2:
            break
    return middle


def window_reply(counts, low, high):
    if low > high:
        raise ValueError("window lower endpoint exceeds upper endpoint")
    return [sum(n for v, n in counts.items() if v < low),
            sorted((v, n) for v, n in counts.items() if low <= v <= high),
            sum(n for v, n in counts.items() if v > high)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", help="UTF-8 JSON frequency table, or - for stdin")
    parser.add_argument("--window", nargs=2, type=int, metavar=("LOW", "HIGH"),
                        help="return the two tail counts and inclusive in-window frequencies")
    args = parser.parse_args()
    try:
        data = (sys.stdin.buffer.read() if args.file == "-" else Path(args.file).read_bytes())
        counts = histogram(json.loads(data.decode("utf-8-sig")))
        reply = central_values(counts) if args.window is None else window_reply(counts, *args.window)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Cannot build median reply: {error}\n")
    print(json.dumps(reply, separators=(",", ":")))


if __name__ == "__main__":
    main()
