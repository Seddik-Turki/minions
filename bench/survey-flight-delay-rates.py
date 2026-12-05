"""Replay carrier delay rates from daily worker counts on the pinned nycflights13 CSV."""
import argparse
import csv
import hashlib
from collections import Counter
from fractions import Fraction
from itertools import combinations
from pathlib import Path


def recovery_bounds(total, late_departures, late_arrivals):
    return max(0, late_departures - late_arrivals), min(late_departures, total - late_arrivals)


def replay(path, transitions=False):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42":
            raise ValueError("Unexpected flights.csv digest")
    daily = {}
    totals = Counter()
    paired = Counter()
    daily_margins = {}
    with path.open(newline="", encoding="utf-8") as stream:
        for row in csv.DictReader(stream):
            if transitions:
                dep, arr = row["dep_delay"], row["arr_delay"]
                if dep and arr:
                    late_dep, late_arr = int(dep) >= 15, int(arr) >= 15
                    paired[late_dep, late_arr] += 1
                    date = row["year"], row["month"], row["day"]
                    margins = daily_margins.setdefault(date, [0, 0, 0])
                    margins[0] += 1
                    margins[1] += late_dep
                    margins[2] += late_arr
                else:
                    paired[None] += 1
                continue
            carrier = row["carrier"]
            totals[carrier] += 1
            if row["arr_delay"]:
                key = (carrier, row["year"], row["month"], row["day"])
                counts = daily.setdefault(key, [0, 0])
                counts[0] += int(row["arr_delay"]) >= 15
                counts[1] += 1
    if transitions:
        recovered = paired[True, False]
        became_late = paired[False, True]
        both_late = paired[True, True]
        both_on_time = paired[False, False]
        print(f"Both delays recorded: {recovered + became_late + both_late + both_on_time}, "
              f"incomplete rows: {paired[None]}")
        print(f"Late to on time: {recovered}, on time to late: {became_late}, "
              f"late both times: {both_late}, on time both times: {both_on_time}")
        print(f"Net increase in late flights: {became_late - recovered}")
        total = recovered + became_late + both_late + both_on_time
        low, high = recovery_bounds(total, recovered + both_late, became_late + both_late)
        print(f"Possible recoveries from annual margins: {low} to {high}")
        intervals = [recovery_bounds(*values) for values in daily_margins.values()]
        print(f"Possible recoveries from {len(intervals)} daily margins: "
              f"{sum(lo for lo, _ in intervals)} to {sum(hi for _, hi in intervals)}")
        return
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
    parser.add_argument("--transitions", action="store_true",
                        help="Count paired departure and arrival outcomes at the 15-minute threshold.")
    args = parser.parse_args()
    replay(args.flights, args.transitions)
