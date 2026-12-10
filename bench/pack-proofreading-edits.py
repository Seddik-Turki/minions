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


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def packet_lines(report, limit):
    page, hunks = report
    prefix = b"[" + json_bytes(page) + b",["
    suffix = b"]]\n"
    overhead = len(prefix) + len(suffix)
    if overhead > limit:
        raise ValueError(f"Empty page packet needs {overhead} bytes (limit {limit})")
    lines, group = [], []
    used = overhead
    for index, hunk in enumerate(hunks, 1):
        item = json_bytes(hunk)
        if overhead + len(item) > limit:
            raise ValueError(f"Edit block {index} needs {overhead + len(item)} bytes (limit {limit})")
        if used + bool(group) + len(item) > limit:
            lines.append(prefix + b",".join(group) + suffix)
            group = []
            used = overhead
        used += bool(group) + len(item)
        group.append(item)
    lines.append(prefix + b",".join(group) + suffix)
    return lines


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--page-id", required=True, help="stable page or document identifier")
    parser.add_argument("--context-lines", type=int, default=2)
    parser.add_argument("--max-packet-bytes", type=int, help="split whole edit blocks into capped JSON lines")
    args = parser.parse_args()
    if args.max_packet_bytes is not None and args.max_packet_bytes < 1:
        parser.error("--max-packet-bytes must be positive")
    try:
        before = args.before.read_bytes().decode("utf-8")
        after = args.after.read_bytes().decode("utf-8")
        report = change_packet(args.page_id, before, after, args.context_lines)
        if args.max_packet_bytes is None:
            sys.stdout.buffer.write(json_bytes(report) + b"\n")
        else:
            sys.stdout.buffer.writelines(packet_lines(report, args.max_packet_bytes))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
