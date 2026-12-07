"""Replay the published USGS shortlist, optionally comparing the original broader export."""
import argparse
import csv
import io
import json
from decimal import Decimal, InvalidOperation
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


def qualifying_events(text, minimum_magnitude=7):
    events = {}
    reader = csv.DictReader(io.StringIO(text, newline=""), strict=True)
    header = reader.fieldnames or []
    for field in ("id", "mag", "depth"):
        if header.count(field) != 1:
            raise ValueError(f"Expected exactly one {field!r} column")
    for row in reader:
        if None in row or None in row.values():
            raise ValueError(f"Row width differs from header at line {reader.line_num}")
        magnitude = finite_decimal(row["mag"])
        if minimum_magnitude is not None and magnitude < minimum_magnitude:
            continue
        event_id = row["id"]
        if not event_id or not event_id.strip() or event_id in events:
            raise ValueError(f"Missing or duplicate qualifying event ID at line {reader.line_num}: {event_id!r}")
        events[event_id] = magnitude, finite_decimal(row["depth"])
    return events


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
    args = parser.parse_args()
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
