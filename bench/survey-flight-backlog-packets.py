"""Compare monthly worker-response sizes for the pinned NYC backlog review."""
import argparse
import csv
import hashlib
import json
from collections import Counter
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("flights", type=Path)
args = parser.parse_args()
with args.flights.open("rb") as source:
    if hashlib.file_digest(source, "sha256").hexdigest() != "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42":
        parser.error("expected the pinned nycflights13 flights CSV")

months = [Counter() for _ in range(12)]
with args.flights.open(newline="", encoding="utf-8-sig") as source:
    for row in csv.DictReader(source):
        month = months[int(row["month"]) - 1]
        month[int(row["day"]), row["origin"]] += row["dep_time"] == ""

def size(packets):
    return sum(len((json.dumps(rows, separators=(",", ":")) + "\n").encode())
               for rows in packets)

full = [[[d, o, n] for (d, o), n in sorted(month.items())] for month in months]
histograms = [sorted(Counter(month.values()).items()) for month in months]
combined = Counter()
for histogram in histograms:
    combined.update(dict(histogram))
total = sum(count * days for count, days in combined.items())
covered = 0
for cutoff in sorted(combined, reverse=True):
    covered += cutoff * combined[cutoff]
    if 2 * covered >= total:
        break

followup = [[row for row in rows if row[2] >= cutoff] for rows in full]

def select(packets):
    ordered = sorted((-n, m, d, o) for m, rows in enumerate(packets, 1)
                     for d, o, n in rows)
    assignments = []
    covered = 0
    for neg_count, m, d, o in ordered:
        if 2 * covered >= total:
            break
        assignments.append((m, d, o))
        covered -= neg_count
    assert 2 * covered >= total
    return assignments

assert select(followup) == select(full)
print(json.dumps({"fullBytes": size(full), "histogramBytes": size(histograms),
                  "followupBytes": size(followup), "cutoff": cutoff,
                  "candidateDays": sum(map(len, followup)),
                  "selectedDays": len(select(followup))}, indent=2))
