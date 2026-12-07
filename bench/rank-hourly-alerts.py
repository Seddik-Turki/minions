"""Rank UTC hours from disjoint log slices. Input CSV columns: hourStart,alerts,records."""
import argparse
import csv
import json
import re
from bisect import bisect_right
from collections import defaultdict
from fractions import Fraction
from pathlib import Path


def read_hour_counts(paths, unique_hours_per_file):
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

    return hours


def shortlist_packet(path, depth, unique_hours_per_file=False):
    if type(depth) is not int or depth < 1:
        raise ValueError("shortlist depth must be a positive integer")
    counts = read_hour_counts([path], unique_hours_per_file)
    ordered = sorted((h for h in counts if counts[h][1]), key=lambda h: (-counts[h][0], h))
    if not ordered:
        raise ValueError(f"{path}: cannot export a slice without observed records")
    return {"hours": [[h, counts[h][0]] for h in ordered[:depth]],
            "maxOmitted": counts[ordered[depth]][0] if len(ordered) > depth else 0,
            "minHour": min(ordered), "maxHour": max(ordered)}


def rank_hours(paths, minimum, limit, *, unique_hours_per_file=False):
    if any(type(value) is not int or value < 1 for value in (minimum, limit)):
        raise ValueError("minimum and limit must be positive integers")
    hours = read_hour_counts(paths, unique_hours_per_file)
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


def missing_hour_gaps(counts, limit, *, notify_after=None, include_boundaries=False):
    """Rank internal gaps between positive-record UTC hours, longest then earliest."""
    if type(limit) is not int or limit < 1:
        raise ValueError("gap limit must be a positive integer")
    if notify_after is not None and (type(notify_after) is not int or notify_after < 1):
        raise ValueError("notification threshold must be a positive integer")
    observed = sorted(hour for hour, (_, records) in counts.items() if records > 0)
    gaps = []
    for earlier, later in zip(observed, observed[1:]):
        start = earlier + 3600
        if start < later:
            gaps.append({"firstMissing": start, "endExclusive": later,
                         "missingHours": (later - start) // 3600})
    gaps.sort(key=lambda gap: (-gap["missingHours"], gap["firstMissing"]))
    report = {"observedHours": len(observed), "gapCount": len(gaps),
              "totalMissingHours": sum(gap["missingHours"] for gap in gaps), "gaps": gaps[:limit]}
    if include_boundaries:
        report["firstObservedHour"] = observed[0] if observed else None
        report["lastObservedHour"] = observed[-1] if observed else None
    if notify_after is not None:
        durations = [gap["missingHours"] for gap in gaps if gap["missingHours"] >= notify_after]
        flagged_hours = sum(durations)
        report["notificationPolicy"] = {
            "afterMissingHours": notify_after, "notifications": len(durations),
            "hoursInFlaggedGaps": flagged_hours,
            "hoursAfterNotification": flagged_hours - notify_after * len(durations),
            "gapsEndingAtThreshold": durations.count(notify_after),
        }
    return report


def spaced_review_hours(counts, minimum, limit, separation):
    """Maximize alerts in at most limit hours separated by the given number of hours."""
    if any(type(value) is not int or value < 1 for value in (minimum, limit, separation)):
        raise ValueError("minimum, limit and separation must be positive integers")
    starts = sorted(h for h in counts if counts[h][1] >= minimum and counts[h][0] > 0)
    prior = [bisect_right(starts, h - separation * 3600) for h in starts]
    choices = []
    best = [0] * (len(starts) + 1)
    for _ in range(min(limit, len(starts))):
        layer = [0]
        take = bytearray(len(starts))
        for i, h in enumerate(starts):
            score = counts[h][0] + best[prior[i]]
            if score > layer[-1]:
                take[i] = 1
                layer.append(score)
            else:
                layer.append(layer[-1])
        if layer == best:
            break
        choices.append(take)
        best = layer

    selected = []
    end = len(starts)
    for take in reversed(choices):
        while end and not take[end - 1]:
            end -= 1
        if not end:
            break
        selected.append(starts[end - 1])
        end = prior[end - 1]
    selected.reverse()
    return {"minSeparationHours": separation, "maxHours": limit, "coveredAlerts": best[-1],
            "selectedRecords": sum(counts[h][1] for h in selected), "hourStarts": selected}


def half_alert_hours(counts):
    """Fewest separate UTC hours covering at least half the alerts, earliest on ties."""
    total = sum(alerts for alerts, _ in counts.values())
    required = (total + 1) // 2
    covered = records = 0
    selected = []
    for hour in sorted(counts, key=lambda h: (-counts[h][0], h)):
        if covered >= required:
            break
        alerts, volume = counts[hour]
        covered += alerts
        records += volume
        selected.append(hour)
    ranges = []
    for hour in sorted(selected):
        if ranges and ranges[-1]["endExclusive"] == hour:
            ranges[-1]["endExclusive"] += 3600
        else:
            ranges.append({"start": hour, "endExclusive": hour + 3600})
    return {"totalAlerts": total, "requiredAlerts": required, "coveredAlerts": covered,
            "selectedRecords": records, "hourStarts": selected, "ranges": ranges}


def half_alert_window(counts):
    """Shortest whole-hour interval covering half the alerts, earliest on ties."""
    total = sum(alerts for alerts, _ in counts.values())
    required = (total + 1) // 2
    result = {"totalAlerts": total, "totalRecords": sum(records for _, records in counts.values()),
              "requiredAlerts": required, "window": None}
    if total == 0:
        return result
    hours = sorted(hour for hour in counts if counts[hour][0])
    left = 0
    alerts = 0
    best_span = None
    for end in hours:
        alerts += counts[end][0]
        while alerts - counts[hours[left]][0] >= required:
            alerts -= counts[hours[left]][0]
            left += 1
        start = hours[left]
        span = (end - start) // 3600 + 1
        if alerts >= required and (best_span is None or span < best_span):
            best_span = span
            result["window"] = {"start": start, "endExclusive": end + 3600,
                                "elapsedHours": span, "alerts": alerts}
    window = result["window"]
    window["records"] = sum(records for hour, (_, records) in counts.items()
                            if window["start"] <= hour < window["endExclusive"])
    return result


def unique_packet_fields(pairs):
    fields = {}
    for key, value in pairs:
        if key in fields:
            raise ValueError(f"repeated packet field {key}")
        fields[key] = value
    return fields


def verify_shortlists(path, limit):
    """Bound top-K membership from one range-aware JSON packet per disjoint slice."""
    lower = defaultdict(int)
    reported_caps = defaultdict(int)
    changes = defaultdict(int)
    with path.open(encoding="utf-8-sig") as stream:
        for line_number, line in enumerate(stream, 1):
            try:
                packet = json.loads(line, object_pairs_hook=unique_packet_fields)
                if not isinstance(packet, dict):
                    raise ValueError("expected a packet object")
                lo, hi, cap = (packet[key] for key in ("minHour", "maxHour", "maxOmitted"))
                if (any(type(n) is not int for n in (lo, hi, cap)) or
                        lo % 3600 or hi % 3600 or hi < lo or cap < 0):
                    raise ValueError("invalid UTC range or omission cap")
                rows = packet["hours"]
                if not isinstance(rows, list) or not rows:
                    raise ValueError("expected named hour/count pairs")
                seen = set()
                for row in rows:
                    if not isinstance(row, list) or len(row) != 2:
                        raise ValueError("expected an hour/count pair")
                    hour, count = row
                    if (type(hour) is not int or hour % 3600 or not lo <= hour <= hi
                            or type(count) is not int or count < cap or hour in seen):
                        raise ValueError("invalid or repeated named hour/count")
                    seen.add(hour)
                    lower[hour] += count
                    reported_caps[hour] += cap
                if cap and len(seen) == (hi - lo) // 3600 + 1:
                    raise ValueError("positive omitted count with no omitted hour")
                changes[lo] += cap
                changes[hi + 3600] -= cap
            except KeyError as error:
                raise ValueError(f"{path}:{line_number}: missing required packet field {error.args[0]}") from error
            except ValueError as error:
                raise ValueError(f"{path}:{line_number}: {error}") from error
    if not lower:
        raise ValueError("expected at least one shortlist packet")
    selected = sorted(lower, key=lambda h: (-lower[h], h))[:limit]
    selected_set = set(selected)
    # Between these points every hour is unnamed and the covering caps are constant.
    points = set(changes) | set(lower) | {h + 3600 for h in lower}
    covering_cap = 0
    selected_upper = {}
    outsider = 0
    for h in sorted(points):
        covering_cap += changes.get(h, 0)
        upper = lower.get(h, 0) + covering_cap - reported_caps.get(h, 0)
        if h in selected_set:
            selected_upper[h] = upper
        else:
            outsider = max(outsider, upper)
    certified = len(selected) == limit and lower[selected[-1]] > outsider
    # Even at equal counts the earlier UTC hour ranks first.
    order_certified = certified and all(
        (-lower[a], a) < (-selected_upper[b], b) for a, b in zip(selected, selected[1:])
    )
    return {"selected": [{"hourStart": h, "lowerBound": lower[h], "upperBound": selected_upper[h]}
                         for h in selected],
            "outsiderUpperBound": outsider, "certified": certified, "orderCertified": order_certified}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", nargs="+", type=Path, help="slice count CSVs, or one JSONL file with --verify-shortlists")
    parser.add_argument("--min-records", type=int, default=1)
    parser.add_argument("--top", type=int, default=10)
    parser.add_argument("--unique-hours-per-file", action="store_true",
                        help="require each UTC hour to occur at most once in each input file")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--emit-shortlist", action="store_true",
                      help="emit one compact alert-count packet from one slice CSV, using --top as the depth")
    mode.add_argument("--verify-shortlists", action="store_true",
                        help="verify top alert-count membership from range-aware JSONL packets")
    parser.add_argument("--require-certified", action="store_true",
                        help="with --verify-shortlists, exit 3 if membership is uncertified")
    mode.add_argument("--half-alert-window", action="store_true",
                      help="find the earliest shortest continuous UTC interval containing at least half the recorded alerts")
    mode.add_argument("--missing-hour-gaps", action="store_true",
                      help="show the longest internal intervals without records, using --top as the display limit")
    mode.add_argument("--min-separation-hours", metavar="H", type=int,
                      help="maximize covered alerts in up to --top hours whose UTC starts are at least H hours apart")
    mode.add_argument("--half-alert-hours", action="store_true",
                      help="select the fewest independent UTC hours covering half the alerts and return their ranges")
    parser.add_argument("--notify-after", type=int, metavar="H",
                        help="with --missing-hour-gaps, evaluate one notification after H consecutive empty hours")
    parser.add_argument("--include-boundaries", action="store_true",
                        help="with --missing-hour-gaps, include the first and last positive-record UTC hours")
    args = parser.parse_args()
    if args.include_boundaries and not args.missing_hour_gaps:
        parser.error("--include-boundaries requires --missing-hour-gaps")
    if args.notify_after is not None and (not args.missing_hour_gaps or args.notify_after < 1):
        parser.error("--notify-after requires --missing-hour-gaps and a positive hour count")
    if args.require_certified and not args.verify_shortlists:
        parser.error("--require-certified requires --verify-shortlists")
    if min(args.min_records, args.top) < 1:
        parser.error("--min-records and --top must be positive")
    try:
        if args.verify_shortlists:
            if len(args.inputs) != 1 or args.min_records != 1 or args.unique_hours_per_file:
                parser.error("--verify-shortlists requires one JSONL file and no CSV filters")
            result = verify_shortlists(args.inputs[0], args.top)
        elif args.missing_hour_gaps:
            if args.min_records != 1:
                parser.error("--missing-hour-gaps uses every hour with records")
            result = missing_hour_gaps(read_hour_counts(args.inputs, args.unique_hours_per_file), args.top,
                                       notify_after=args.notify_after, include_boundaries=args.include_boundaries)
        elif args.min_separation_hours is not None:
            counts = read_hour_counts(args.inputs, args.unique_hours_per_file)
            result = spaced_review_hours(counts, args.min_records, args.top, args.min_separation_hours)
        elif args.half_alert_window or args.half_alert_hours:
            if args.min_records != 1 or args.top != 10:
                parser.error("half-alert review uses all recorded alerts and takes no ranking filters")
            review = half_alert_window if args.half_alert_window else half_alert_hours
            result = review(read_hour_counts(args.inputs, args.unique_hours_per_file))
        elif args.emit_shortlist:
            if len(args.inputs) != 1 or args.min_records != 1:
                parser.error("--emit-shortlist requires one slice CSV and no minimum-volume filter")
            result = shortlist_packet(args.inputs[0], args.top, args.unique_hours_per_file)
        else:
            result = rank_hours(args.inputs, args.min_records, args.top, unique_hours_per_file=args.unique_hours_per_file)
    except (ValueError, OSError, csv.Error) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, separators=(",", ":")) if args.emit_shortlist else json.dumps(result, indent=2))
    if args.require_certified and not result["certified"]:
        parser.exit(3)
