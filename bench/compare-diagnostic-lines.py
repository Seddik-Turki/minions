"""Compare two diagnostic captures by exact line and occurrence count."""
import argparse
from collections import Counter
import json
from io import TextIOWrapper
from pathlib import Path


def line_counts(path):
    with path.open("rb") as stream:
        prefix = stream.peek(2)[:2]
        encoding = "utf-16" if prefix in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig"
        with TextIOWrapper(stream, encoding=encoding) as text:
            return Counter(line.removesuffix("\n") for line in text)


def difference(old, new):
    return [{"text": text, "count": count} for text, count in (old - new).items()]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    args = parser.parse_args()
    try:
        before = line_counts(args.before)
        after = line_counts(args.after)
    except (OSError, UnicodeError) as error:
        parser.exit(1, f"Cannot read diagnostic capture: {error}\n")
    print(json.dumps({"beforeLines": sum(before.values()), "afterLines": sum(after.values()),
                      "removed": difference(before, after), "added": difference(after, before)},
                     ensure_ascii=True, indent=2))
