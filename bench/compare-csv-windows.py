"""Compare distinct CSV keys in two consecutive rolling calendar-month windows."""
from collections import Counter, defaultdict
import argparse
import csv
import json
from operator import itemgetter
import re
import sys


def month_label(index):
    year, month = divmod(index, 12)
    return f"{year:04}-{month+1:02}"


def read_periods(path, year_field, month_field, key_fields, start, width, evidence, require_nonblank):
    year, month = map(int, start.split("-"))
    first = year * 12 + month - 1
    periods = [set() for _ in range(width + 1)]
    observed_months = set()
    first_lines = {} if evidence else None
    with open(path, encoding="utf-8-sig", newline="") as stream:
        rows = csv.reader(stream, strict=True)
        header = next(rows, [])
        fields = [year_field, month_field, *key_fields]
        if require_nonblank is not None:
            fields.append(require_nonblank)
        for name in fields:
            if header.count(name) != 1:
                raise ValueError(f"Expected exactly one header named {name}")
        y, m = header.index(year_field), header.index(month_field)
        key_indexes = [header.index(name) for name in key_fields]
        read_key = itemgetter(*key_indexes)
        required = header.index(require_nonblank) if require_nonblank is not None else None
        for row in rows:
            if not row:
                continue
            if len(row) != len(header):
                raise ValueError(f"CSV line {rows.line_num}: row width differs from header")
            if row[y] == "0000" or not re.fullmatch(r"[0-9]{4}", row[y]) or not re.fullmatch(r"0?[1-9]|1[0-2]", row[m]):
                raise ValueError(f"CSV line {rows.line_num}: invalid year or month")
            offset = int(row[y]) * 12 + int(row[m]) - 1 - first
            if 0 <= offset <= width:
                observed_months.add(offset)
                if required is not None and not row[required].strip():
                    continue
                for index in key_indexes:
                    if not row[index].strip():
                        raise ValueError(f"CSV line {rows.line_num}: empty {header[index]}")
                key = read_key(row)
                periods[offset].add(key)
                if evidence:
                    first_lines.setdefault((offset, key), rows.line_num)
    missing = [month_label(first + i) for i in range(len(periods)) if i not in observed_months]
    if missing:
        raise ValueError("No observed rows for required months: " + ", ".join(missing))
    return periods, first_lines, first


def arrival_report(args, width):
    periods, first_lines, first = read_periods(args.csv_file, args.year, args.month, args.key,
                                               args.start, width, args.evidence, args.require_nonblank)
    last = dict.fromkeys(periods[0], 0)
    first_seen = returning = 0
    events = []
    for offset in range(1, len(periods)):
        for key in sorted(periods[offset] - periods[offset - 1]):
            prior = last.get(key)
            if prior is None:
                first_seen += 1
            else:
                returning += 1
            if not args.summary:
                event = {"month": month_label(first + offset), "key": key,
                         "lastSeen": None if prior is None else month_label(first + prior)}
                if args.evidence:
                    event["csvEndLine"] = first_lines[offset, key]
                    event["lastSeenCsvEndLine"] = None if prior is None else first_lines[prior, key]
                events.append(event)
        last.update(dict.fromkeys(periods[offset], offset))
    report = {"start": args.start, "through": args.through, "keyColumns": args.key,
              "firstSeen": first_seen, "returning": returning}
    if not args.summary:
        report["events"] = events
    return report


def alert_report(args, width):
    periods, _, first = read_periods(args.csv_file, args.year, args.month, args.key, args.start,
                                    width, False, args.require_nonblank)
    by_key = defaultdict(list)
    for offset, keys in enumerate(periods):
        for key in keys:
            by_key[key].append(offset)
    events = []
    counts = Counter()
    affected = 0
    keys_by_outcome = Counter()
    for key, active in sorted(by_key.items()):
        outcomes = set()
        for i, last in enumerate(active):
            alert = last + args.absent_months
            following = active[i+1] if i+1 < len(active) else None
            if alert > width or (following is not None and following <= alert):
                continue
            deadline = alert + args.followup_months
            if following is not None and following <= deadline:
                outcome = "returned"
            elif deadline <= width:
                outcome = "expired"
            else:
                outcome = "unresolved"
            counts[outcome] += 1
            if args.count_alert_keys:
                outcomes.add(outcome)
            if args.summary:
                continue
            events.append({"key": key, "lastActive": month_label(first + last),
                           "alert": month_label(first + alert), "deadline": month_label(first + deadline),
                           "nextActive": None if following is None else month_label(first + following),
                           "outcome": outcome})
        if outcomes:
            affected += 1
            keys_by_outcome.update(outcomes)
    result = {"start": args.start, "through": args.through, "keyColumns": args.key,
            "absentMonths": args.absent_months, "followupMonths": args.followup_months,
            "alerts": sum(counts.values()), "returned": counts["returned"], "expired": counts["expired"],
            "unresolved": counts["unresolved"]}
    if args.count_alert_keys:
        result["distinctKeys"] = {"any": affected, **{name: keys_by_outcome[name]
                                  for name in ("returned", "expired", "unresolved")}}
    if not args.summary:
        result["events"] = events
    return result


def compare(path, year_field, month_field, key_field, start, width, min_active_months=1, *, evidence=False, require_nonblank=None, summary=False, count_continuing_by=None, member_changes_by=None):
    if evidence and summary:
        raise ValueError("Choose either evidence or summary")
    if not 1 <= min_active_months <= width:
        raise ValueError("--min-active-months must be between 1 and the window length")
    key_fields = [key_field] if isinstance(key_field, str) else list(key_field)
    if not key_fields or len(set(key_fields)) != len(key_fields):
        raise ValueError("Expected distinct key columns")
    if member_changes_by is not None:
        if evidence or summary:
            raise ValueError("--member-changes-by cannot be combined with --evidence or --summary")
        if len(key_fields) < 2:
            raise ValueError("--member-changes-by needs at least two --key columns: a group and a member")
        if member_changes_by not in key_fields:
            raise ValueError(f"--member-changes-by column {member_changes_by!r} must be selected with --key")
    if count_continuing_by is not None:
        if not summary:
            raise ValueError("--count-continuing-by requires --summary")
        if count_continuing_by not in key_fields:
            raise ValueError(f"--count-continuing-by column {count_continuing_by!r} must be selected with --key")
    periods, first_lines, first = read_periods(path, year_field, month_field, key_fields, start, width, evidence, require_nonblank)
    def label(offset):
        return month_label(first + offset)
    retained = Counter(key for month_keys in periods[1:-1] for key in month_keys)
    stable = {key for key, count in retained.items() if count >= min_active_months}
    old = stable | {key for key in periods[0] if retained[key] + 1 >= min_active_months}
    new = stable | {key for key in periods[-1] if retained[key] + 1 >= min_active_months}
    result = {"oldWindow": [label(0), label(width-1)], "newWindow": [label(1), label(width)],
              "oldDistinct": len(old), "newDistinct": len(new)}
    if summary:
        shared = old & new
        continuing = len(shared)
        result.update(addedCount=len(new)-continuing, removedCount=len(old)-continuing,
                      continuingCount=continuing)
        if count_continuing_by is not None:
            count = continuing
            if len(key_fields) > 1:
                index = key_fields.index(count_continuing_by)
                count = len({key[index] for key in shared})
            result["continuingDistinct"] = {"column": count_continuing_by, "count": count}
    elif member_changes_by is not None:
        index = key_fields.index(member_changes_by)
        def grouped(keys):
            groups = defaultdict(set)
            for key in keys:
                groups[key[index]].add(key[:index] + key[index+1:])
            return groups
        before, after = grouped(old), grouped(new)
        continuing_groups = before.keys() & after.keys()
        changes = []
        for group in sorted(continuing_groups):
            prior, current = before[group], after[group]
            if prior != current:
                changes.append({"group": group, "oldCount": len(prior), "newCount": len(current),
                                "removed": sorted(prior-current), "added": sorted(current-prior)})
        result.update(windowMonths=width, groupColumn=member_changes_by, memberColumns=[k for k in key_fields if k != member_changes_by],
                      continuingGroups=len(continuing_groups), changedGroups=changes)
    else:
        result.update(added=sorted(new-old), removed=sorted(old-new))
    if len(key_fields) > 1:
        result["keyColumns"] = key_fields
    if require_nonblank is not None:
        result["requiredNonblank"] = require_nonblank
    if min_active_months != 1:
        result["minActiveMonths"] = min_active_months
    if evidence:
        locations = {
            key: [{"month": label(i), "csvEndLine": first_lines[i, key]}
                  for i, keys in enumerate(periods) if key in keys]
            for key in sorted(old ^ new)
        }
        result["activeMonthEvidence"] = locations if len(key_fields) == 1 else [
            {"key": key, "months": months} for key, months in locations.items()]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file")
    for field in ("year", "month"):
        parser.add_argument("--" + field, required=True, metavar="COLUMN")
    parser.add_argument("--key", required=True, action="append", metavar="COLUMN", help="repeat for a composite key")
    parser.add_argument("--start", required=True, metavar="YYYY-MM", help="first month of the older window")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--through", metavar="YYYY-MM", help="last observed month for an absence-alert report")
    parser.add_argument("--arrivals", action="store_true",
                        help="with --through, classify keys absent the preceding month; --start seeds history")
    parser.add_argument("--absent-months", type=int, help="consecutive absent months to trigger an alert")
    parser.add_argument("--followup-months", type=int, help="months after each alert in which to check for a return")
    parser.add_argument("--count-alert-keys", action="store_true",
                        help="count distinct keys with any alert and within each outcome")
    mode.add_argument("--months", type=int, help="months in each window")
    parser.add_argument("--min-active-months", type=int, default=1,
                        help="minimum distinct months with at least one row for the key (default: 1)")
    parser.add_argument("--require-nonblank", metavar="COLUMN", help="count only rows with a nonblank value in this column")
    parser.add_argument("--count-continuing-by", metavar="KEY_COLUMN",
                        help="with --summary, count distinct values of this column among continuing keys")
    detail = parser.add_mutually_exclusive_group()
    detail.add_argument("--member-changes-by", metavar="KEY_COLUMN",
                        help="show added and removed member tuples for changed groups present in both windows")
    detail.add_argument("--summary", action="store_true", help="return aggregate counts without per-key details")
    detail.add_argument("--evidence", action="store_true",
                        help="cite first matching CSV record end lines for changed keys or for current and prior arrivals")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", args.start):
        parser.error("--start must be YYYY-MM")
    first_year, first_month = map(int, args.start.split("-"))
    if args.through is not None:
        if not re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", args.through):
            parser.error("--through must be YYYY-MM")
        year, month = map(int, args.through.split("-"))
        width = (year-first_year)*12 + month-first_month
        if args.arrivals and (args.absent_months is not None or args.followup_months is not None or args.count_alert_keys):
            parser.error("--arrivals does not take absence-alert options")
        if first_year < 1 or width < 0:
            parser.error("expected an ordered month range within years 0001 through 9999")
        if not args.arrivals and min(args.absent_months or 0, args.followup_months or 0) < 1:
            parser.error("alert mode needs an ordered month range and positive --absent-months and --followup-months")
        if ((args.evidence and not args.arrivals) or args.count_continuing_by or args.member_changes_by
                or args.min_active_months != 1 or len(set(args.key)) != len(args.key)):
            parser.error("alert mode requires distinct keys and does not accept rolling-window report options")
    elif args.arrivals:
        parser.error("--arrivals requires --through")
    elif args.count_alert_keys:
        parser.error("--count-alert-keys requires --through")
    elif args.absent_months is not None or args.followup_months is not None:
        parser.error("alert thresholds require --through")
    elif first_year < 1 or not 1 <= args.months <= (9999-first_year)*12 + 12-first_month:
        parser.error("expected a positive window length with both windows inside years 0001 through 9999")
    try:
        if args.arrivals:
            result = arrival_report(args, width)
        elif args.through:
            result = alert_report(args, width)
        else:
            result = compare(args.csv_file, args.year, args.month, args.key, args.start, args.months,
                             args.min_active_months, evidence=args.evidence, require_nonblank=args.require_nonblank, summary=args.summary,
                             count_continuing_by=args.count_continuing_by, member_changes_by=args.member_changes_by)
        print(json.dumps(result))
    except (OSError, ValueError, csv.Error) as error:
        sys.exit(f"Could not compare windows: {error}")
