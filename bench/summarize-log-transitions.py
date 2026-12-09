"""Summarize one BGL-format log slice from stdin as a UTF-8 JSONL worker reply."""

import argparse
from collections import Counter
import json
import sys


def summarize(lines, slice_id):
    runs = []
    changes = Counter()
    for number, line in enumerate(lines, 1):
        if number == 1:
            line = line.removeprefix(b"\xef\xbb\xbf")
        fields = line.split(None, 1)
        if not fields or fields[0] == b"-":
            continue
        try:
            tag = fields[0].decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"invalid UTF-8 tag at slice line {number}") from exc
        if runs and runs[-1] == tag:
            continue
        if runs:
            changes[runs[-1], tag] += 1
        runs.append(tag)
    ends = [runs[0], runs[-1]] if runs else []
    counts = [[a, b, n] for (a, b), n in sorted(changes.items())]
    packets = ([slice_id, runs], [slice_id, ends, counts])
    bodies = (json.dumps(packet, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
              for packet in packets)
    return min(bodies, key=len) + b"\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--slice", type=int, required=True, help="zero-based slice ID")
    args = parser.parse_args()
    if args.slice < 0:
        parser.error("--slice must be nonnegative")
    try:
        packet = summarize(sys.stdin.buffer, args.slice)
    except ValueError as exc:
        parser.exit(1, f"{exc}\n")
    sys.stdout.buffer.write(packet)


if __name__ == "__main__":
    main()
