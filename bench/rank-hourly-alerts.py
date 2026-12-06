"""Rank UTC hours from disjoint log slices. Input CSV columns: hourStart,alerts,records."""
import argparse
import csv
import json
import re
from collections import defaultdict
from fractions import Fraction
from pathlib import Path


def rank_hours(paths, minimum, limit, *, unique_hours_per_file=False):
    if any(type(value) is not int or value < 1 for value in (minimum, limit)):
        raise ValueError("minimum and limit must be positive integers")
    hours = defaultdict(lambda: [0, 0])
    seen = set()
    for path in paths:
        resolved = path.resolve()
        if resolved in seen:
            raise ValueError(f"repeated input file: {path}")
        seen.add(resolved)
        with path.open(encoding="utf-8-sig", newline="") as stream:
            rows = csv.DictReader(stream, strict=True)
            fields = ("hourStart", "alerts", "records")
            if not rows.fieldnames or any(rows.fieldnames.count(f) != 1 for f in fields):
                raise ValueError(f"{path}: expected one column each for {', '.join(fields)}")
            first_lines = {}
            for row in rows:
                start, alerts, records = (row[f] or "" for f in fields)
                if (None in row or not re.fullmatch(r"-?[0-9]+", start)
                        or not all(re.fullmatch(r"[0-9]+", s) for s in (alerts, records))):
                    raise ValueError(f"{path}:{rows.line_num}: expected integer hourStart, alerts and records")
                start, alerts, records = map(int, (start, alerts, records))
                if start % 3600 or alerts > records:
                    raise ValueError(f"{path}:{rows.line_num}: unaligned UTC hour or alerts exceed records")
                if unique_hours_per_file:
                    if start in first_lines:
                        raise ValueError(f"{path}:{rows.line_num}: repeated hourStart {start} "
                                         f"(first seen on line {first_lines[start]})")
                    first_lines[start] = rows.line_num
                hours[start][0] += alerts
                hours[start][1] += records

    eligible = [h for h in hours if hours[h][1] >= minimum]

    def top(score):
        ranked = sorted(eligible, key=lambda h: (-score(h), h))
        selected = ranked[:limit]
        omitted_ties = 0
        if len(ranked) > limit:
            cutoff = score(selected[-1])
            for h in ranked[limit:]:
                if score(h) != cutoff:
                    break
                omitted_ties += 1
        rows = [{"hourStart": h, "alerts": hours[h][0], "records": hours[h][1]}
                for h in selected]
        return rows, omitted_ties

    by_count, count_ties = top(lambda h: hours[h][0])
    by_share, share_ties = top(lambda h: Fraction(*hours[h]))
    return {"observedHours": len(hours), "eligibleHours": len(eligible),
            "byAlertCount": by_count, "byAlertShare": by_share,
            "omittedAtCutoff": {"byAlertCount": count_ties, "byAlertShare": share_ties}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", nargs="+", type=Path, help="counts from nonoverlapping log slices")
    parser.add_argument("--min-records", type=int, default=1)
    parser.add_argument("--top", type=int, default=10)
    parser.add_argument("--unique-hours-per-file", action="store_true",
                        help="require each UTC hour to occur at most once in each input file")
    args = parser.parse_args()
    if min(args.min_records, args.top) < 1:
        parser.error("--min-records and --top must be positive")
    try:
        result = rank_hours(args.csv, args.min_records, args.top, unique_hours_per_file=args.unique_hours_per_file)
    except (ValueError, OSError, csv.Error) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, indent=2))
