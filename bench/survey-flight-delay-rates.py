"""Replay carrier delay rates from daily worker counts on the pinned nycflights13 CSV."""
import argparse
import csv
import hashlib
from collections import Counter
from fractions import Fraction
from itertools import combinations
from pathlib import Path


def replay(path):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42":
            raise ValueError("Unexpected flights.csv digest")
    daily = {}
    totals = Counter()
    with path.open(newline="", encoding="utf-8") as stream:
        for row in csv.DictReader(stream):
            carrier = row["carrier"]
            totals[carrier] += 1
            if row["arr_delay"]:
                key = (carrier, row["year"], row["month"], row["day"])
                counts = daily.setdefault(key, [0, 0])
                counts[0] += int(row["arr_delay"]) >= 15
                counts[1] += 1
    rates = {}
    bounds = {}
    for carrier in sorted(totals):
        days = [counts for key, counts in daily.items() if key[0] == carrier]
        late = sum(count for count, _ in days)
        observed = sum(count for _, count in days)
        pooled = Fraction(late, observed)
        mean_daily = sum(Fraction(count, n) for count, n in days) / len(days)
        rates[carrier] = pooled, mean_daily
        total = totals[carrier]
        low = Fraction(late, total)
        high = Fraction(late + total - observed, total)
        bounds[carrier] = low, high
        print(f"{carrier}: {late}/{observed}, missing {totals[carrier]-observed}, "
              f"eligible days {len(days)}, pooled {float(pooled):.2%}, daily mean {float(mean_daily):.2%}, "
              f"all-record bounds [{float(low):.2%}, {float(high):.2%}]")
    strict = reversible = touching = 0
    for a, b in combinations(rates, 2):
        low_a, high_a = bounds[a]
        low_b, high_b = bounds[b]
        if high_a < low_b or high_b < low_a:
            strict += 1
        elif high_a > low_b and high_b > low_a:
            reversible += 1
        else:
            touching += 1
        if (rates[a][0] - rates[b][0]) * (rates[a][1] - rates[b][1]) < 0:
            print(f"Ranking reversal: {a}, {b}")
    print(f"All-record comparisons: {strict} fixed strict orders, "
          f"{reversible} admit both strict orders, {touching} other (tie possible)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    replay(parser.parse_args().flights)
