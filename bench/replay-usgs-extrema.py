"""Replay the published USGS shortlist, optionally comparing the original broader export."""
import argparse
import csv
import io
import json
from decimal import Decimal
from itertools import groupby
from pathlib import Path


def qualifying_events(text):
    events = {}
    for row in csv.DictReader(io.StringIO(text)):
        magnitude = Decimal(row["mag"])
        if magnitude < 7:
            continue
        event_id = row["id"]
        if not event_id or event_id in events:
            raise ValueError(f"Missing or duplicate qualifying event ID: {event_id!r}")
        events[event_id] = magnitude, Decimal(row["depth"])
    return events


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
    parser.add_argument("--catalog", type=Path, help="Broader USGS CSV for the same time window")
    parser.add_argument("--depth-candidates", action="store_true",
                        help="list rows needed to recover all strongest events at any inclusive minimum depth")
    args = parser.parse_args()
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
