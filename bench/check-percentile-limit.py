"""Check an inclusive upper limit on the 95th percentile of grouped integer measurements."""
import argparse
import csv
import json
import re
from dataclasses import dataclass
from pathlib import Path


@dataclass
class Counts:
    observed: int = 0
    missing: int = 0
    qualifying: int = 0
    largest_within: int | None = None
    smallest_above: int | None = None

    def add(self, value, limit):
        self.observed += 1
        if value <= limit:
            self.qualifying += 1
            if self.largest_within is None or self.largest_within < value:
                self.largest_within = value
        elif self.smallest_above is None or value < self.smallest_above:
            self.smallest_above = value

    def report(self, limit):
        nearest = linear = None
        if self.observed:
            nearest = 100 * self.qualifying >= 95 * self.observed
            index, remainder = divmod(95 * (self.observed - 1), 100)
            if self.qualifying <= index:
                linear = False
            elif self.qualifying > index + bool(remainder):
                linear = True
            else:
                linear = ((100 - remainder) * self.largest_within
                          + remainder * self.smallest_above <= 100 * limit)
        return {"observed": self.observed, "missing": self.missing, "atOrBelow": self.qualifying,
                "largestAtOrBelow": self.largest_within, "smallestAbove": self.smallest_above,
                "nearestRankPass": nearest, "linearPass": linear}


def read_groups(path, groups, group_columns, value_column, limit):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        header = next(reader, [])
        columns = [*group_columns, value_column]
        if len(set(columns)) != len(columns) or any(header.count(col) != 1 for col in columns):
            raise ValueError(f"{path}: Each requested column must be distinct and appear exactly once in the header")
        indices = [header.index(col) for col in group_columns]
        measure = header.index(value_column)
        for row in reader:
            if len(row) != len(header):
                raise ValueError(f"{path}: CSV line {reader.line_num}: unexpected field count")
            key = tuple(row[i] for i in indices)
            if key not in groups:
                groups[key] = Counts()
            raw = row[measure].strip()
            if not raw:
                groups[key].missing += 1
            elif re.fullmatch(r"[+-]?[0-9]+", raw):
                groups[key].add(int(raw), limit)
            else:
                raise ValueError(f"{path}: CSV line {reader.line_num}: expected an integer or blank measurement")


def check(paths, group_columns, value_column, limit):
    groups = {}
    seen = set()
    for path in [paths] if isinstance(paths, Path) else paths:
        info = path.stat()
        identity = (info.st_dev, info.st_ino) if info.st_ino else path.resolve()
        if identity in seen:
            raise ValueError(f"Repeated input file: {path}")
        seen.add(identity)
        read_groups(path, groups, group_columns, value_column, limit)
    return {"groupColumns": group_columns, "valueColumn": value_column, "limit": limit,
            "groups": [{"key": key, **groups[key].report(limit)} for key in sorted(groups)]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path, nargs="+", help="one or more disjoint CSV exports")
    parser.add_argument("--group", action="append", required=True, help="group column (repeatable)")
    parser.add_argument("--value", required=True, help="integer measurement column")
    parser.add_argument("--limit", required=True, type=int)
    args = parser.parse_args()
    try:
        print(json.dumps(check(args.csv, args.group, args.value, args.limit), indent=2))
    except (ValueError, OSError, csv.Error) as error:
        parser.exit(1, f"Could not check percentile limit: {error}\n")

