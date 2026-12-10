"""Identify missing ranges in directory-scoped citation replies."""
import argparse
import hashlib
import json
import sys
from pathlib import Path


def unique_fields(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError(f"Repeated field {key!r}")
        result[key] = value
    return result


def packet_range(packet, roster):
    if not isinstance(packet, list) or len(packet) != 4:
        raise ValueError("Expected [directory, offset, filenames, stream]")
    directory, start, names, stream = packet
    if not isinstance(directory, str) or directory not in roster:
        raise ValueError(f"Unknown directory {directory!r}")
    if type(start) is not int or start < 0:
        raise ValueError("Expected a nonnegative integer offset")
    if not isinstance(names, list) or not all(isinstance(name, str) and name for name in names):
        raise ValueError("Expected a filename table")
    if not isinstance(stream, list) or not stream:
        raise ValueError("Expected a nonempty citation stream")
    needs_fragment = False
    end = start
    for index, item in enumerate(stream):
        if type(item) is int and 0 <= item < len(names) and not needs_fragment:
            needs_fragment = True
        elif isinstance(item, str) and index > 0:
            end += 1
            needs_fragment = False
        else:
            raise ValueError(f"Invalid citation stream at item {index}")
    if needs_fragment or end > roster[directory]:
        raise ValueError("Incomplete filename run or range beyond directory size")
    return directory, start, end


def plan(roster, replies, allow_repeats=False):
    if not isinstance(roster, dict) or any(type(n) is not int or n < 0 for n in roster.values()):
        raise ValueError("Expected a JSON object mapping directories to nonnegative counts")
    ranges = {directory: [] for directory in roster}
    fingerprints = {}
    for line_number, line in enumerate(replies, 1):
        try:
            packet = json.loads(line)
            directory, start, end = packet_range(packet, roster)
            if allow_repeats:
                key = (directory, start, end)
                canonical = json.dumps(packet, ensure_ascii=True, separators=(",", ":"))
                digest = hashlib.sha256(canonical.encode("ascii")).digest()
                if key in fingerprints:
                    if fingerprints[key] != digest:
                        raise ValueError(f"Conflicting replies in {directory!r} at offset {start}")
                    continue
                fingerprints[key] = digest
        except ValueError as error:
            raise ValueError(f"Reply line {line_number}: {error}") from error
        ranges[directory].append((start, end))
    missing = []
    for directory, intervals in ranges.items():
        position = 0
        for start, end in sorted(intervals):
            if start < position:
                raise ValueError(f"Overlapping replies in {directory!r} at offset {start}")
            if start > position:
                missing.append([directory, position, start])
            position = end
        if position < roster[directory]:
            missing.append([directory, position, roster[directory]])
    return missing


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("roster", type=Path, help="JSON object with expected counts")
    parser.add_argument("replies", type=Path, help="one complete JSON reply per line")
    parser.add_argument("--allow-repeats", action="store_true",
                        help="count repeated copies of the same JSON packet once")
    args = parser.parse_args()
    try:
        roster = json.loads(args.roster.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_fields)
        with args.replies.open(encoding="utf-8-sig") as replies:
            missing = plan(roster, replies, args.allow_repeats)
    except (OSError, ValueError) as error:
        sys.exit(str(error))
    print(json.dumps({"missingRanges": missing}, ensure_ascii=True, separators=(",", ":")))


if __name__ == "__main__":
    main()
