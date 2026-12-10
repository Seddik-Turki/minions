"""Export changed lines and nearby context for a proofreading worker."""
import argparse
from difflib import SequenceMatcher
import json
from itertools import zip_longest
from pathlib import Path
import sys


def change_packet(page, before, after, context=2, *, rule_line=None):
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
    if rule_line is None:
        return [page, hunks]
    if not 1 <= rule_line <= len(right):
        raise ValueError(f"Rule line {rule_line} is outside current text ({len(right)} lines)")
    return [page, hunks, {"currentLine": rule_line, "text": right[rule_line - 1]}]


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def encoded_blocks(hunks, available, split_lines):
    for index, hunk in enumerate(hunks, 1):
        item = json_bytes(hunk)
        if not split_lines or len(item) <= available:
            yield index, item
            continue
        start, _, prior, replacement = hunk
        for old, new in zip_longest(prior.splitlines(keepends=True),
                                    replacement.splitlines(keepends=True), fillvalue=""):
            stop = start + int(bool(old))
            yield index, json_bytes([start, stop, old, new])
            start = stop


def packet_lines(report, limit, *, split_lines=False):
    page, hunks = report[:2]
    prefix = b"[" + json_bytes(page) + b",["
    suffix = b"]]\n"
    if len(report) == 3:
        suffix = b"]," + json_bytes(report[2]) + b"]\n"
    overhead = len(prefix) + len(suffix)
    if overhead > limit:
        raise ValueError(f"Empty page packet needs {overhead} bytes (limit {limit})")
    lines, group = [], []
    used = overhead
    for index, item in encoded_blocks(hunks, limit - overhead, split_lines):
        if overhead + len(item) > limit:
            label = f"Line pair in edit block {index}" if split_lines else f"Edit block {index}"
            raise ValueError(f"{label} needs {overhead + len(item)} bytes (limit {limit})")
        if used + bool(group) + len(item) > limit:
            lines.append(prefix + b",".join(group) + suffix)
            group = []
            used = overhead
        used += bool(group) + len(item)
        group.append(item)
    lines.append(prefix + b",".join(group) + suffix)
    return lines


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description=__doc__,
        epilog="Packet: [page, edits, optionalRule]. Each edit is [start, stop, oldText, newText]; "
               "start and stop are zero-based line offsets in the old text (stop excluded). "
               "The optional rule gives currentLine (one-based) and text from the current edition.")
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--page-id", required=True, help="stable page or document identifier")
    parser.add_argument("--context-lines", type=int, default=2)
    parser.add_argument("--max-packet-bytes", type=int, help="split whole edit blocks into capped JSON lines")
    parser.add_argument("--split-lines", action="store_true", help="divide oversized blocks into ordered old/new line pairs")
    parser.add_argument("--rule-line", type=int, help="attach this one-based line of the current text to every packet")
    args = parser.parse_args()
    if args.split_lines and args.max_packet_bytes is None:
        parser.error("--split-lines requires --max-packet-bytes")
    if args.max_packet_bytes is not None and args.max_packet_bytes < 1:
        parser.error("--max-packet-bytes must be positive")
    try:
        before = args.before.read_bytes().decode("utf-8")
        after = args.after.read_bytes().decode("utf-8")
        report = change_packet(args.page_id, before, after, args.context_lines, rule_line=args.rule_line)
        if args.max_packet_bytes is None:
            sys.stdout.buffer.write(json_bytes(report) + b"\n")
        else:
            sys.stdout.buffer.writelines(packet_lines(report, args.max_packet_bytes, split_lines=args.split_lines))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
