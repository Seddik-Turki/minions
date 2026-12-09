"""Summarize one BGL-format log slice from stdin as a UTF-8 JSONL worker reply."""

import argparse
from collections import Counter
from itertools import pairwise
from pathlib import Path
import json
import sys


def tag_runs(lines):
    previous = None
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
        if tag != previous:
            yield tag
            previous = tag


def packet_line(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"


def summarize(lines, slice_id, header_only=False, full_if_fits=None):
    tags = tag_runs(lines)
    if header_only:
        first = next(tags, None)
        if first is None:
            return packet_line([slice_id, []])
        last = first
        changes = 0
        for last in tags:
            changes += 1
        return packet_line([slice_id, [first, last, changes]])

    runs = list(tags)
    changes = Counter(pairwise(runs))
    ends = [runs[0], runs[-1]] if runs else []
    counts = [[a, b, n] for (a, b), n in sorted(changes.items())]
    packets = ([slice_id, runs], [slice_id, ends, counts])
    if full_if_fits is None:
        return min(map(packet_line, packets), key=len)
    complete = min((packet_line(["full", packet]) for packet in packets), key=len)
    if len(complete) <= full_if_fits:
        return complete
    fields = [*ends, len(runs) - 1] if ends else []
    return packet_line(["header", [slice_id, fields]])


def count_requested(lines, slice_id, request):
    if not isinstance(request, list) or len(request) != 2:
        raise ValueError("expected [slice,orderedPairs]")
    source, pairs = request
    if type(source) is not int or source != slice_id:
        raise ValueError("request slice ID differs from --slice")
    if not isinstance(pairs, list):
        raise ValueError("expected an ordered list of tag pairs")
    counts = {}
    for pair in pairs:
        if (not isinstance(pair, list) or len(pair) != 2
                or not all(isinstance(tag, str) and tag for tag in pair) or pair[0] == pair[1]):
            raise ValueError("expected two different nonempty tags per pair")
        key = tuple(pair)
        if key in counts:
            raise ValueError("repeated tag pair in request")
        counts[key] = 0
    for key in pairwise(tag_runs(lines)):
        if key in counts:
            counts[key] += 1
    return packet_line([slice_id, list(counts.values())])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--slice", type=int, required=True, help="zero-based slice ID")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--header", action="store_true",
                        help="emit only [slice,[firstTag,lastTag,internalChanges]] or [slice,[]]")
    modes.add_argument("--count-request", type=Path, metavar="FILE",
                       help="read [slice,orderedPairs] and emit counts in the same order")
    modes.add_argument("--full-if-fits", type=int, metavar="BYTES",
                       help="return tagged full detail if it fits, otherwise a tagged header")
    args = parser.parse_args()
    if args.full_if_fits is not None and args.full_if_fits < 0:
        parser.error("--full-if-fits must be nonnegative")
    if args.slice < 0:
        parser.error("--slice must be nonnegative")
    try:
        if args.count_request is None:
            packet = summarize(sys.stdin.buffer, args.slice, args.header, args.full_if_fits)
        else:
            request = json.loads(args.count_request.read_text(encoding="utf-8-sig"))
            packet = count_requested(sys.stdin.buffer, args.slice, request)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    sys.stdout.buffer.write(packet)


if __name__ == "__main__":
    main()
