"""Check an inclusive upper limit on the 95th percentile of grouped integer measurements."""
import argparse
import csv
import json
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path


@dataclass
class Counts:
    observed: int = 0
    missing: int = 0
    qualifying: int = 0
    largest_within: int | None = None
    smallest_above: int | None = None
    at_limit: int = 0

    values: list[int] | Counter | None = None

    def cutoff_bounds(self, percent, absolute):
        rank = (percent * (self.observed + self.missing) + 99) // 100
        low_rank = rank - self.missing
        lower = 0 if absolute else None
        upper = None
        if isinstance(self.values, Counter):
            seen = 0
            for value in sorted(self.values):
                end = seen + self.values[value]
                if seen < low_rank <= end:
                    lower = value
                if seen < rank <= end:
                    upper = value
                    break
                seen = end
        else:
            ordered = sorted(self.values)
            if low_rank > 0:
                lower = ordered[low_rank - 1]
            if rank <= self.observed:
                upper = ordered[rank - 1]
        return {"percent": percent, "possibleAt": lower, "certainAt": upper}

    def add(self, value, limit):
        if isinstance(self.values, Counter):
            self.values[value] += 1
        elif self.values is not None:
            self.values.append(value)
        self.observed += 1
        if value <= limit:
            self.qualifying += 1
            self.at_limit += value == limit
            if self.largest_within is None or self.largest_within < value:
                self.largest_within = value
        elif self.smallest_above is None or value < self.smallest_above:
            self.smallest_above = value

    def report(self, limit, missing_bounds=False, append_margins=False, compare_strict=False):
        nearest = linear = strict_linear = None
        below = self.qualifying - self.at_limit
        if self.observed:
            nearest = 100 * self.qualifying >= 95 * self.observed
            index, remainder = divmod(95 * (self.observed - 1), 100)
            if self.qualifying <= index:
                linear = strict_linear = False
            elif self.qualifying > index + bool(remainder):
                linear = True
                # Both endpoints qualify. A lower endpoint below the limit has positive weight.
                strict_linear = below > index
            else:
                weighted = (100 - remainder) * self.largest_within + remainder * self.smallest_above
                linear = weighted <= 100 * limit
                strict_linear = weighted < 100 * limit
        report = {"observed": self.observed, "missing": self.missing, "atOrBelow": self.qualifying,
                "largestAtOrBelow": self.largest_within, "smallestAbove": self.smallest_above,
                "nearestRankPass": nearest, "linearPass": linear}
        if compare_strict:
            report["strictComparison"] = {
                "atLimit": self.at_limit, "belowLimit": below,
                "nearestRankPass": 100 * below >= 95 * self.observed if self.observed else None,
                "linearPass": strict_linear,
            }
        if missing_bounds:
            total = self.observed + self.missing
            required = (95 * total + 99) // 100
            # Smallest number of newly classified blanks that settles each outcome.
            within_needed = max(0, required - self.qualifying)
            above_needed = max(0, self.qualifying + self.missing - required + 1)
            report["allRowsNearestRank"] = {
                "missingWithinNeededToPass": within_needed if total and within_needed <= self.missing else None,
                "missingAboveNeededToFail": above_needed if total and above_needed <= self.missing else None,
                "rows": total, "requiredAtOrBelow": required,
                "passIfAllMissingAbove": self.qualifying >= required if total else None,
                "passIfAllMissingWithin": self.qualifying + self.missing >= required if total else None,
            }
            if 0 < within_needed <= self.missing and 0 < above_needed <= self.missing:
                report["allRowsNearestRank"]["oneMissingValueCanEstablish"] = [
                    outcome for outcome, needed in (("pass", within_needed), ("fail", above_needed))
                    if needed == 1
                ]
        if append_margins:
            # 20*k >= 19*n passes. A new qualifying row adds one to the
            # difference; a new over-limit row subtracts nineteen.
            margin = 20 * self.qualifying - 19 * self.observed
            report["observedAppendMargins"] = {
                "newWithinNeededToPass": max(0, -margin) if self.observed else 1,
                "newAboveNeededToFail": max(0, margin // 19 + 1) if self.observed else 1,
            }
        return report


def location(path, first, last):
    if first == last:
        return f"{path}: CSV line {first}"
    return f"{path}: CSV lines {first}-{last}"


def integer_cell(raw, column, path, start, end):
    raw = raw.strip()
    if not raw:
        return None
    if not re.fullmatch(r"[+-]?[0-9]+", raw):
        raise ValueError(f"{location(path, start, end)}: expected an integer or blank measurement in {column}")
    return int(raw)


def read_groups(path, groups, group_columns, value_column, limit, id_columns, ids, where_present, subtract=None, absolute=False, keep_values=False, count_repeats=False):
    excluded = 0
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        header = next(reader, [])
        columns = [*group_columns, value_column]
        if subtract is not None:
            columns.append(subtract)
        if len(set(columns)) != len(columns) or any(header.count(col) != 1 for col in columns):
            raise ValueError(f"{path}: Each requested column must be distinct and appear exactly once in the header")
        indices = [header.index(col) for col in group_columns]
        measure = header.index(value_column)
        baseline = header.index(subtract) if subtract is not None else None
        if any(header.count(col) != 1 for col in id_columns):
            raise ValueError(f"{path}: ID column must appear exactly once in the header")
        id_indices = [header.index(col) for col in id_columns]
        if where_present is not None and header.count(where_present) != 1:
            raise ValueError(f"{path}: --where-present column must appear exactly once in the header")
        selector = header.index(where_present) if where_present is not None else None
        previous_end = reader.line_num
        for row in reader:
            start, end = previous_end + 1, reader.line_num
            previous_end = end
            if len(row) != len(header):
                raise ValueError(f"{location(path, start, end)}: unexpected field count")
            if id_indices:
                record_id = tuple(row[i] for i in id_indices)
                if any(not part.strip() for part in record_id):
                    raise ValueError(f"{location(path, start, end)}: blank observation ID")
                if record_id in ids:
                    original = ids[record_id]
                    raise ValueError(f"{location(path, start, end)}: repeated observation ID "
                                     f"(first seen at {location(*original)})")
                ids[record_id] = (path, start, end)
            if selector is not None and not row[selector].strip():
                excluded += 1
                continue
            key = tuple(row[i] for i in indices)
            if key not in groups:
                values = [] if keep_values else None
                groups[key] = Counts(values=Counter() if count_repeats else values)
            value = integer_cell(row[measure], value_column, path, start, end)
            if baseline is not None:
                before = integer_cell(row[baseline], subtract, path, start, end)
                value = None if value is None or before is None else value - before
            if value is None:
                groups[key].missing += 1
            else:
                groups[key].add(abs(value) if absolute else value, limit)
    return excluded


def check(paths, group_columns, value_column, limit, id_column=None, missing_bounds=False, where_present=None, append_margins=False, unresolved_only=False, subtract=None, absolute=False, observed_failures_only=False, fixed_sample_margins=False, compare_strict=False, cutoff_percent=None, count_repeats=False):
    if count_repeats and cutoff_percent is None:
        raise ValueError("--count-repeats requires --cutoff-percent")
    if cutoff_percent is not None and (type(cutoff_percent) is not int or not 1 <= cutoff_percent <= 100):
        raise ValueError("--cutoff-percent requires an integer from 1 to 100")
    excluded = 0
    groups = {}
    seen = set()
    id_columns = [id_column] if isinstance(id_column, str) else (id_column or [])
    if len(set(id_columns)) != len(id_columns):
        raise ValueError("Each ID column must be specified once")
    ids = {} if id_columns else None
    for path in [paths] if isinstance(paths, Path) else paths:
        info = path.stat()
        identity = (info.st_dev, info.st_ino) if info.st_ino else path.resolve()
        if identity in seen:
            raise ValueError(f"Repeated input file: {path}")
        seen.add(identity)
        excluded += read_groups(path, groups, group_columns, value_column, limit, id_columns, ids, where_present, subtract, absolute, cutoff_percent is not None, count_repeats)
    rows = []
    for key in sorted(groups):
        row = groups[key].report(limit, missing_bounds or unresolved_only, append_margins, compare_strict)
        if observed_failures_only and row["nearestRankPass"] is not False:
            continue
        if unresolved_only:
            bounds = row["allRowsNearestRank"]
            if bounds["passIfAllMissingAbove"] == bounds["passIfAllMissingWithin"]:
                continue
        if fixed_sample_margins:
            n, k = row["observed"], row["atOrBelow"]
            required = n - n // 20
            row["fixedSampleMargins"] = {
                "aboveToWithinNeededToPass": max(0, required - k) if n and (not absolute or limit >= 0) else None,
                "withinToAboveNeededToFail": max(0, k - required + 1) if n else None,
            }
        if cutoff_percent is not None:
            row["cutoffBounds"] = groups[key].cutoff_bounds(cutoff_percent, absolute)
        rows.append({"key": key, **row})
    report = {"groupColumns": group_columns, "valueColumn": value_column, "limit": limit, "groups": rows}
    if absolute:
        report["absolute"] = True
    if subtract is not None:
        report["subtractColumn"] = subtract
    if observed_failures_only:
        report["groupsWithoutObservations"] = sum(group.observed == 0 for group in groups.values())
    if unresolved_only or observed_failures_only:
        report["groupsChecked"] = len(groups)
    if where_present is not None:
        report["population"] = {"wherePresent": where_present, "excludedRows": excluded}
    if ids is not None:
        fields = {"column": id_columns[0]} if len(id_columns) == 1 else {"columns": id_columns}
        report["identityCheck"] = {**fields, "uniqueRows": len(ids)}
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path, nargs="+", help="one or more disjoint CSV exports")
    parser.add_argument("--group", action="append", required=True, help="group column (repeatable; values retain surrounding whitespace)")
    parser.add_argument("--value", required=True, help="integer measurement column")
    parser.add_argument("--absolute", action="store_true", help="compare the absolute measurement with the limit; applied after --subtract")
    parser.add_argument("--subtract", metavar="COLUMN", help="subtract this integer column from --value on each row; either operand blank counts as one missing measurement")
    parser.add_argument("--limit", required=True, type=int)
    parser.add_argument("--id", action="append", help="observation ID column (repeat for a composite key). IDs match exactly, including surrounding whitespace. Whitespace-only IDs are invalid.")
    parser.add_argument("--missing-bounds", action="store_true",
                        help="include all-row nearest-rank decisions under both extreme assignments of missing values")
    parser.add_argument("--where-present", metavar="COLUMN",
                        help="include rows with a nonblank value in COLUMN. ID checks still cover every input row.")
    parser.add_argument("--append-margins", action="store_true",
                        help="count new within-limit or over-limit observations needed to pass or fail nearest-rank p95; existing blanks stay missing")
    parser.add_argument("--unresolved-only", action="store_true",
                        help="return only groups where assigning missing measurements can change the nearest-rank decision; includes missing bounds")
    parser.add_argument("--observed-failures-only", action="store_true",
                        help="return groups whose nearest-rank p95 exceeds the limit on recorded measurements; count groups with no observations separately")
    parser.add_argument("--fixed-sample-margins", action="store_true",
                        help="minimum existing measurements that must cross the limit to pass or fail nearest-rank p95; blanks stay missing")
    parser.add_argument("--compare-strict", action="store_true",
                        help="also compare observed nearest-rank and linear p95 with a strict upper limit and report the number exactly at the limit")
    parser.add_argument("--cutoff-percent", type=int, metavar="PERCENT",
                        help="include possible and certain inclusive cutoffs at this whole percentage of all rows (1-100)")
    parser.add_argument("--count-repeats", action="store_true",
                        help="store a frequency table for --cutoff-percent, useful for repeated integer values")
    args = parser.parse_args()
    try:
        print(json.dumps(check(args.csv, args.group, args.value, args.limit, args.id, args.missing_bounds, args.where_present, args.append_margins, args.unresolved_only, args.subtract, args.absolute, args.observed_failures_only, args.fixed_sample_margins, args.compare_strict, args.cutoff_percent, args.count_repeats), indent=2))
    except (ValueError, OSError, csv.Error) as error:
        parser.exit(1, f"Could not check percentile limit: {error}\n")

