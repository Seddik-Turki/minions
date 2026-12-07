"""Replay the published USGS shortlist, optionally comparing the original broader export."""
import argparse
import csv
import io
import json
import re
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from itertools import groupby
from pathlib import Path


def finite_decimal(value):
    try:
        number = Decimal(value)
    except (TypeError, InvalidOperation):
        raise ValueError(f"expected a finite decimal, got {value!r}") from None
    if not number.is_finite():
        raise ValueError(f"expected a finite decimal, got {value!r}")
    return number


def catalog_rows(stream, fields):
    reader = csv.DictReader(stream, strict=True)
    header = reader.fieldnames or []
    for field in fields:
        if header.count(field) != 1:
            raise ValueError(f"Expected exactly one {field!r} column")
    for row in reader:
        if None in row or None in row.values():
            raise ValueError(f"Row width differs from header at line {reader.line_num}")
        yield reader.line_num, row


def qualifying_events(text, minimum_magnitude=7):
    events = {}
    for line, row in catalog_rows(io.StringIO(text, newline=""), ("id", "mag", "depth")):
        magnitude = finite_decimal(row["mag"])
        if minimum_magnitude is not None and magnitude < minimum_magnitude:
            continue
        event_id = row["id"]
        if not event_id or not event_id.strip() or event_id in events:
            raise ValueError(f"Missing or duplicate qualifying event ID at line {line}: {event_id!r}")
        events[event_id] = magnitude, finite_decimal(row["depth"])
    return events


def map_matches(stream, labels, utc_filter=None, half_even=False):
    # Each axis keeps its own displayed precision, including trailing zeros.
    cells = []
    for label, limit in zip(labels, (90, 180)):
        if not re.fullmatch(r"[+-]?[0-9]+(?:\.[0-9]+)?", label):
            raise ValueError(f"Expected a displayed coordinate, got {label!r}")
        center = Decimal(label)
        if abs(center) > limit:
            raise ValueError(f"Coordinate {label!r} exceeds {limit} degrees")
        half = Fraction(10) ** center.as_tuple().exponent / 2
        cells.append((Fraction(center), half, limit, center.as_tuple().digits[-1] % 2 == 0))
    if utc_filter is not None:
        fmt = "%Y-%m-%d" if len(utc_filter) == 10 else "%Y-%m-%dT%H:%M"
        if len(utc_filter) not in (10, 16) or datetime.strptime(utc_filter, fmt).isoformat()[:len(utc_filter)] != utc_filter:
            raise ValueError("Expected UTC date YYYY-MM-DD or minute YYYY-MM-DDTHH:MM")
    seen = set()
    matches = []
    for line, row in catalog_rows(stream, ("id", "time", "latitude", "longitude", "mag")):
        key = row["id"]
        if not key.strip() or key in seen:
            raise ValueError(f"Missing or duplicate event ID at line {line}: {key!r}")
        seen.add(key)
        inside = True
        for field, (center, half, limit, even_digit) in zip(("latitude", "longitude"), cells):
            value = Fraction(finite_decimal(row[field]))
            if abs(value) > limit:
                raise ValueError(f"Invalid {field} at line {line}")
            delta = abs(value - center)
            accepts_midpoint = even_digit if half_even else abs(value) < abs(center)
            if delta > half or (delta == half and not accepts_midpoint):
                inside = False
        if inside and utc_filter is not None:
            stamp = datetime.fromisoformat(row["time"].replace("Z", "+00:00"))
            if stamp.tzinfo is None:
                raise ValueError(f"Missing UTC offset at line {line}")
            inside = stamp.astimezone(timezone.utc).isoformat().startswith(utc_filter)
        if inside:
            matches.append([line, key, row["time"], row["latitude"], row["longitude"], row["mag"]])
    return {"columns": ["endingCsvLine", "id", "time", "latitude", "longitude", "mag"], "rows": matches}


def depth_review(stream, cutoff):
    seen = set()
    crossing, missing = [], []
    always = never = 0
    for line, row in catalog_rows(stream, ("id", "depth", "depthError")):
        key = row["id"]
        if not key.strip() or key in seen:
            raise ValueError(f"Missing or duplicate event ID at line {line}: {key!r}")
        seen.add(key)
        depth = Fraction(finite_decimal(row["depth"]))
        item = [line, key, row["depth"], row["depthError"]]
        if not row["depthError"]:
            missing.append(item)
            continue
        error = Fraction(finite_decimal(row["depthError"]))
        if error < 0:
            raise ValueError(f"Negative depthError at line {line}")
        if depth - error >= cutoff:
            always += 1
        elif depth + error < cutoff:
            never += 1
        else:
            crossing.append(item)
    return {"minimumDepthKm": str(cutoff), "columns": ["endingCsvLine", "id", "depth", "depthError"],
            "always": always, "never": never, "rows": crossing, "missingErrorRows": missing}


def depth_summaries(events, cutoffs):
    ordered = sorted(events, key=lambda key: events[key][1], reverse=True)
    count = 0
    peak = None
    winners = []
    reports = {}
    for cutoff in sorted(set(cutoffs), reverse=True):
        while count < len(ordered) and events[ordered[count]][1] >= cutoff:
            key = ordered[count]
            magnitude = events[key][0]
            if peak is None or magnitude > peak:
                winners = []
                peak = magnitude
            if magnitude == peak:
                winners.append(key)
            count += 1
        reports[cutoff] = {"eligible": count, "maxMagnitude": str(peak) if peak is not None else None,
                           "eventIds": sorted(winners)}
    return [{"minimumDepthKm": str(cutoff), **reports[cutoff]} for cutoff in cutoffs]


def depth_candidates(events):
    """Preserve every event that ties for highest magnitude at some minimum depth."""
    ordered = sorted(sorted(events), key=lambda key: events[key][1], reverse=True)
    peak = None
    for depth, group in groupby(ordered, key=lambda key: events[key][1]):
        keys = list(group)
        best = max(events[key][0] for key in keys)
        if peak is None or best >= peak:
            for key in keys:
                if events[key][0] == best:
                    yield {"id": key, "mag": str(best), "depthKm": str(depth)}
            peak = best


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", type=Path, help="USGS CSV export; default replay compares its magnitude-7 subset with the saved snapshot")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--depth-candidates", action="store_true",
                        help="list rows needed to recover all strongest events at any inclusive minimum depth")
    mode.add_argument("--depth-summary", nargs="+", type=finite_decimal, metavar="KM",
                        help="count and rank all rows in --catalog at each inclusive minimum depth")
    mode.add_argument("--all-depths", action="store_true",
                      help="count and rank at every distinct depth in --catalog, deepest first")
    mode.add_argument("--depth-review", type=finite_decimal, metavar="KM",
                      help="export events whose depth plus or minus depthError crosses an inclusive cutoff")
    mode.add_argument("--map-label", nargs=2, metavar=("LAT", "LON"),
                      help="list all events matching the displayed coordinates at their written decimal precision (half-up)")
    parser.add_argument("--half-even", action="store_true", help="with --map-label, round exact decimal ties to the even digit")
    parser.add_argument("--utc", help="restrict --map-label matches to YYYY-MM-DD or YYYY-MM-DDTHH:MM in UTC")
    args = parser.parse_args()
    if args.half_even and args.map_label is None:
        parser.error("--half-even requires --map-label")
    if args.utc is not None and args.map_label is None:
        parser.error("--utc requires --map-label")
    if args.depth_review is not None or args.map_label is not None:
        if args.catalog is None:
            parser.error(("--map-label" if args.map_label else "--depth-review") + " requires --catalog")
        try:
            with args.catalog.open(encoding="utf-8-sig", newline="") as stream:
                if args.map_label:
                    packet = map_matches(stream, args.map_label, args.utc, args.half_even)
                else:
                    packet = depth_review(stream, args.depth_review)
        except (OSError, ValueError, csv.Error) as error:
            parser.exit(1, f"Cannot read event catalog: {error}\n")
        print(json.dumps(packet, separators=(",", ":")))
        return
    if args.depth_summary is not None or args.all_depths:
        if args.catalog is None:
            parser.error("depth summaries require --catalog")
        try:
            events = qualifying_events(args.catalog.read_text(encoding="utf-8-sig"), minimum_magnitude=None)
        except (OSError, ValueError, csv.Error) as error:
            parser.exit(1, f"Cannot read event catalog: {error}\n")
        cutoffs = sorted({depth for _, depth in events.values()}, reverse=True) if args.all_depths else args.depth_summary
        print(json.dumps({"catalogEvents": len(events), "cutoffs": depth_summaries(events, cutoffs)}))
        return
    path = Path(__file__).parent / "receipts" / "usgs-event-extrema.json"
    receipt = json.loads(path.read_text(encoding="utf-8"))
    text = receipt["csv"]
    events = qualifying_events(text)
    lines = text.splitlines()
    for citation in receipt["sourceLines"]:
        number = citation["line"]
        if not 1 <= number <= len(lines) or citation["text"] != lines[number - 1]:
            raise ValueError(f"Receipt citation mismatch at line {number}")
    if args.catalog and qualifying_events(args.catalog.read_text(encoding="utf-8-sig")) != events:
        raise ValueError("Qualifying IDs, magnitudes or depths differ from the published snapshot")
    if args.depth_candidates:
        print(json.dumps(list(depth_candidates(events)), separators=(",", ":")))
        return
    print(f"Qualifying events: {len(events)}")
    for column, label in enumerate(("Magnitude", "Depth (km)")):
        peak = max(values[column] for values in events.values())
        winners = sorted(key for key, values in events.items() if values[column] == peak)
        print(f"{label}: {peak} ({', '.join(winners)})")


if __name__ == "__main__":
    main()
