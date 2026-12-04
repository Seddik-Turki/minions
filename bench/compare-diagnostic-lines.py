"""Compare two diagnostic captures by exact line and occurrence count."""
import argparse
from collections import Counter
import hashlib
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


def sample(text, count, max_chars):
    if max_chars is None or len(text) <= max_chars:
        return {"text": text, "count": count}
    return {"prefix": text[:max_chars], "count": count, "totalChars": len(text),
            "sha256Utf8": hashlib.sha256(text.encode("utf8")).hexdigest()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--limit", type=int, help="show up to this many distinct lines per side, in first-seen order")
    parser.add_argument("--max-chars", type=int, help="limit the displayed prefix of each changed line in Unicode code points")
    args = parser.parse_args()
    if args.max_chars is not None and args.max_chars < 0:
        parser.error("--max-chars must be nonnegative")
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
        report[side] = [sample(text, count, args.max_chars) for text, count in entries]
    print(json.dumps(report, ensure_ascii=True, indent=2))
