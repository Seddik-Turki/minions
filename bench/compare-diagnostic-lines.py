"""Compare two diagnostic captures by exact line and occurrence count."""
import argparse
import codecs
from collections import Counter
import hashlib
import json
from io import TextIOWrapper
from itertools import islice
from pathlib import Path


def line_counts(path, encoding="auto"):
    with path.open("rb") as stream:
        check_unmarked = False
        if encoding == "auto":
            prefix = stream.peek(4)[:4]
            if prefix.startswith((codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE)):
                encoding = "utf-32"
            elif prefix.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
                encoding = "utf-16"
            elif prefix.startswith(codecs.BOM_UTF8):
                encoding = "utf-8-sig"
            else:
                encoding = "utf-8"
                check_unmarked = True
        counts = Counter()
        with TextIOWrapper(stream, encoding=encoding) as text:
            for line in text:
                if check_unmarked and "\x00" in line:
                    raise UnicodeError(f"{path}: NUL in unmarked text; specify the encoding for this input")
                counts[line.removesuffix("\n")] += 1
        return counts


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
    parser.add_argument("--fail-on-added", action="store_true",
                        help="exit 3 after reporting if any complete line gained occurrences")
    for side in ("before", "after"):
        parser.add_argument(f"--{side}-encoding", default="auto",
                            choices=("auto", "utf-8", "utf-8-sig", "utf-16-le", "utf-16-be",
                                     "utf-32-le", "utf-32-be"),
                            help=f"override encoding detection for the {side} file")
    args = parser.parse_args()
    if args.max_chars is not None and args.max_chars < 0:
        parser.error("--max-chars must be nonnegative")
    if args.limit is not None and args.limit < 0:
        parser.error("--limit must be nonnegative")
    try:
        before = line_counts(args.before, args.before_encoding)
        after = line_counts(args.after, args.after_encoding)
    except (OSError, UnicodeError) as error:
        parser.exit(1, f"Cannot read diagnostic capture: {error}\n")
    report = {"beforeLines": sum(before.values()), "afterLines": sum(after.values())}
    added = after - before
    for side, delta in (("removed", before - after), ("added", added)):
        entries = delta.items()
        if args.limit is not None:
            report[side + "Summary"] = {"occurrences": sum(delta.values()), "distinct": len(delta),
                                        "omittedDistinct": max(0, len(delta) - args.limit)}
            entries = islice(entries, min(args.limit, len(delta)))
        report[side] = [sample(text, count, args.max_chars) for text, count in entries]
    print(json.dumps(report, ensure_ascii=True, indent=2))
    if args.fail_on_added and added:
        raise SystemExit(3)
