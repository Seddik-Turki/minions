"""Export changed lines and nearby context for a proofreading worker."""
import argparse
from difflib import SequenceMatcher
import json
from pathlib import Path
import sys


def change_packet(page, before, after, context=2):
    if context < 0:
        raise ValueError("Context lines must be nonnegative")
    left = before.splitlines(keepends=True)
    right = after.splitlines(keepends=True)
    matcher = SequenceMatcher(None, left, right)
    hunks = []
    for group in matcher.get_grouped_opcodes(n=context):
        first, last = group[0], group[-1]
        start, stop = first[1], last[2]
        prior = "".join(left[start:stop])
        replacement = "".join(right[first[3]:last[4]])
        hunks.append([start, stop, prior, replacement])
    return [page, hunks]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--page-id", required=True, help="stable page or document identifier")
    parser.add_argument("--context-lines", type=int, default=2)
    args = parser.parse_args()
    try:
        before = args.before.read_bytes().decode("utf-8")
        after = args.after.read_bytes().decode("utf-8")
        report = change_packet(args.page_id, before, after, args.context_lines)
        body = json.dumps(report, ensure_ascii=False, separators=(",", ":"))
        sys.stdout.buffer.write(body.encode("utf-8") + b"\n")
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
