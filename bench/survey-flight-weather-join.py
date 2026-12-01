"""Audit join cardinality on pinned nycflights13 flight and hourly weather CSVs."""
import argparse
import csv
import hashlib
from collections import Counter
from pathlib import Path


def counts(path, digest, keys):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected input digest for {path.name}")
    totals = [Counter() for _ in keys]
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            for columns, counter in zip(keys, totals):
                counter[tuple(row[column] for column in columns)] += 1
    return totals


def audit(flights, weather):
    keys = [("time_hour",), ("origin", "time_hour"), ("origin", "year", "month", "day", "hour")]
    left = counts(flights, "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42", keys)
    right = counts(weather, "e69580cc3c18070692b6bf2f52e890803a313507c23283b15f06dbbae86451cf", keys)
    print(f"Input: {left[0].total()} flights and {right[0].total()} weather records.")
    for columns, flight_counts, weather_counts in zip(keys, left, right):
        matches = Counter()
        for key, n in flight_counts.items():
            matches[weather_counts[key]] += n
        inner = sum(n * multiplicity for multiplicity, n in matches.items())
        print(f"{'+'.join(columns)}: {matches[0]} unmatched flights, "
              f"{sum(n for m, n in matches.items() if m > 1)} with multiple matches; "
              f"inner join {inner} rows, left join {inner + matches[0]} rows.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    parser.add_argument("weather", type=Path)
    args = parser.parse_args()
    audit(args.flights, args.weather)
