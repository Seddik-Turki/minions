"""Replay airport review assignments and compare monthly boundary handling."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
from collections import Counter, defaultdict
from datetime import date, timedelta

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("flights", type=Path)
args = parser.parse_args()
with args.flights.open("rb") as source:
    if hashlib.file_digest(source, "sha256").hexdigest() != "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42":
        parser.error("expected the pinned nycflights13 flights CSV")

daily = defaultdict(Counter)
with args.flights.open(newline="", encoding="utf-8-sig") as flights:
    for row in csv.DictReader(flights):
        day = date(int(row["year"]), int(row["month"]), int(row["day"]))
        daily[day][row["origin"]] += row["dep_time"] == ""

report = {}
for keep_on_tie in (False, True):
    previous = None
    switches = covered = 0
    monthly_gain = Counter()
    for day in sorted(daily):
        yesterday = daily.get(day - timedelta(days=1))
        if yesterday is None:
            previous = None
            continue
        leaders = sorted(origin for origin, count in yesterday.items()
                         if count == max(yesterday.values()))
        origin = previous if keep_on_tie and previous in leaders else leaders[0]
        switches += previous is not None and origin != previous
        covered += daily[day][origin]
        monthly_gain[day.month] += daily[day][origin] - daily[day]["EWR"]
        previous = origin
    report["stayOnTie" if keep_on_tie else "alphabetical"] = {
        "covered": covered, "switches": switches, "monthlyGainOverEWR": dict(sorted(monthly_gain.items()))
    }


def replay(dates, incoming):
    origin = incoming
    covered = switches = 0
    for day in dates:
        prev = daily[day - timedelta(days=1)]
        leaders = sorted(k for k in prev if prev[k] == max(prev.values()))
        selected = origin if origin in leaders else leaders[0]
        switches += origin is not None and selected != origin
        covered += daily[day][selected]
        origin = selected
    return origin, covered, switches

dates = sorted(day for day in daily if day - timedelta(days=1) in daily)
months = [[day for day in dates if day.month == m] for m in range(1, 13)]
origins = sorted({origin for counts in daily.values() for origin in counts})
packets = [{start: replay(block, start) for start in ([None] if i == 0 else origins)}
           for i, block in enumerate(months)]
origin = None
covered = switches = 0
for packet in packets:
    origin, found, moved = packet[origin]
    covered += found
    switches += moved
assert (origin, covered, switches) == replay(dates, None)
reset = [replay(block, None) for block in months]
assert (covered, switches) == (report["stayOnTie"]["covered"], report["stayOnTie"]["switches"])
report["monthlyReplay"] = {"entries": sum(map(len, packets)), "endingOrigin": origin,
                           "covered": covered, "switches": switches,
                           "resetCovered": sum(row[1] for row in reset),
                           "resetSwitches": sum(row[2] for row in reset)}
print(json.dumps(report, indent=2))
