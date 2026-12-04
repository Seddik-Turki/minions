"""Compare two diagnostic captures by exact line and occurrence count."""
import argparse
from collections import Counter
import json
from io import TextIOWrapper
from itertools import islice
from pathlib import Path


def line_counts(path):
    with path.open("rb") as stream:
        prefix = stream.peek(2)[:2]
        encoding = "utf-16" if prefix in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig"
        with TextIOWrapper(stream, encoding=encoding) as text:
            return Counter(line.removesuffix("\n") for line in text)



if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--limit", type=int, help="show up to this many distinct lines per side, in first-seen order")
    args = parser.parse_args()
    if args.limit is not None and args.limit < 0:
        parser.error("--limit must be nonnegative")
    try:
        before = line_counts(args.before)
        after = line_counts(args.after)
    except (OSError, UnicodeError) as error:
        parser.exit(1, f"Cannot read diagnostic capture: {error}\n")
    report = {"beforeLines": sum(before.values()), "afterLines": sum(after.values())}
    for side, delta in (("removed", before - after), ("added", after - before)):
        entries = delta.items()
        if args.limit is not None:
            report[side + "Summary"] = {"occurrences": sum(delta.values()), "distinct": len(delta),
                                        "omittedDistinct": max(0, len(delta) - args.limit)}
            entries = islice(entries, min(args.limit, len(delta)))
        report[side] = [{"text": text, "count": count} for text, count in entries]
    print(json.dumps(report, ensure_ascii=True, indent=2))
