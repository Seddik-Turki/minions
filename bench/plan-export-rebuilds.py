"""Find rolling exports that need rebuilding from two CSV daily digest manifests."""
import argparse
from datetime import date
import json
from pathlib import Path
import re


def unique_fields(pairs):
    result = {}
    for name, value in pairs:
        if name in result:
            raise ValueError(f"Repeated manifest field: {name}")
        result[name] = value
    return result


def load_manifest(path):
    data = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_fields)
    if not isinstance(data, dict):
        raise ValueError("Expected a daily digest manifest")
    first = date.fromisoformat(data["startDate"]).toordinal()
    last = date.fromisoformat(data["endDate"]).toordinal()
    daily = data["dailySha256"]
    if first > last or not isinstance(daily, list) or len(daily) != last-first+1:
        raise ValueError("Daily digest count must match the inclusive date interval")
    fields = data["dateFields"]
    if not isinstance(fields, list) or len(fields) != 3 or not all(isinstance(f, str) for f in fields):
        raise ValueError("Expected three date field names")
    for digest in (data["sha256"], data["headerSha256"], *daily):
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("Expected a lowercase SHA-256 digest")
    return first, daily, (fields, data["headerSha256"])


def load_cached_starts(path):
    values = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(values, list):
        raise ValueError("Expected a JSON array of cached start dates")
    starts = {date.fromisoformat(value).toordinal() for value in values}
    if len(starts) != len(values):
        raise ValueError("Repeated cached start date")
    return starts


def compare(old, new, width, cached_starts=None, *, source_intervals=False):
    if width < 1:
        raise ValueError("Window must be positive")
    old_start, old_days, old_schema = old
    if cached_starts is not None and any(
        not old_start <= start <= old_start + len(old_days) - width for start in cached_starts
    ):
        raise ValueError("Cached start outside old complete windows")
    new_start, new_days, new_schema = new
    rebuild = []
    intervals = []
    reused = 0
    last_changed = -1
    for i, digest in enumerate(new_days):
        old_index = new_start + i - old_start
        if old_schema != new_schema or not 0 <= old_index < len(old_days) or old_days[old_index] != digest:
            last_changed = i
        start = i-width+1
        if start >= 0:
            if start <= last_changed or (cached_starts is not None and new_start+start not in cached_starts):
                rebuild.append(date.fromordinal(new_start+start).isoformat())
                if source_intervals:
                    first, last = new_start+start, new_start+i
                    if intervals and first <= intervals[-1][1]+1:
                        intervals[-1][1] = last
                    else:
                        intervals.append([first, last])
            else:
                reused += 1
    result = {"reusable": reused, "rebuildStarts": rebuild}
    if source_intervals:
        result["sourceIntervals"] = [[date.fromordinal(day).isoformat() for day in pair] for pair in intervals]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=Path)
    parser.add_argument("new", type=Path)
    parser.add_argument("--window", required=True, type=int)
    parser.add_argument("--cached-starts", type=Path, help="JSON list of available old export start dates")
    parser.add_argument("--source-intervals", action="store_true",
                        help="include inclusive calendar ranges covering all requested rebuilds")
    args = parser.parse_args()
    try:
        cached = load_cached_starts(args.cached_starts) if args.cached_starts else None
        result = compare(load_manifest(args.old), load_manifest(args.new), args.window, cached,
                         source_intervals=args.source_intervals)
    except (KeyError, TypeError, ValueError, OSError) as exc:
        parser.exit(1, f"Invalid input: {exc}\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
