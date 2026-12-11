"""Replay carrier delay rates from daily worker counts on the pinned nycflights13 CSV."""
import argparse
import csv
import hashlib
import json
import subprocess
import sys
from collections import Counter, defaultdict, namedtuple
from fractions import Fraction
from itertools import combinations
from pathlib import Path


def recovery_bounds(total, late_departures, late_arrivals):
    return max(0, late_departures - late_arrivals), min(late_departures, total - late_arrivals)


def threshold_packet_sizes(path):
    months = defaultdict(lambda: defaultdict(list))
    with path.open(newline="", encoding="utf-8") as stream:
        for row in csv.DictReader(stream):
            if row["arr_delay"]:
                months[int(row["month"])][row["carrier"]].append(int(row["arr_delay"]))

    packets = {kind: [] for kind in ("values", "histogram", "dense", "runs", "threshold45")}
    for month, carriers in sorted(months.items()):
        rows = {kind: [] for kind in packets}
        for carrier, delays in sorted(carriers.items()):
            frequencies = Counter(delays)
            qualifying = sum(delay >= 45 for delay in delays)
            assert qualifying == sum(n for delay, n in frequencies.items() if delay >= 45)
            rows["values"].append([carrier, delays])
            rows["histogram"].append([carrier, sorted(frequencies.items())])
            first = min(frequencies)
            dense = [frequencies[d] for d in range(first, max(frequencies) + 1)]
            assert {first + i: n for i, n in enumerate(dense) if n} == dict(frequencies)
            rows["dense"].append([carrier, first, dense])

            runs = []
            for delay, count in sorted(frequencies.items()):
                if not runs or delay != runs[-1][0] + len(runs[-1][1]):
                    runs.append([delay, []])
                runs[-1][1].append(count)
            assert {start + i: n for start, counts in runs
                    for i, n in enumerate(counts)} == dict(frequencies)
            rows["runs"].append([carrier, runs])
            rows["threshold45"].append([carrier, len(delays), qualifying])
        for kind, groups in rows.items():
            packets[kind].append([month, groups])

    script = (
        "const fs=require('node:fs'), enc=require('js-tiktoken').getEncoding('o200k_base');"
        "const packets=JSON.parse(fs.readFileSync(0,'utf8'));"
        "for(const [kind,months] of Object.entries(packets)){"
        "const tokens=months.reduce((sum,m)=>sum+enc.encode(JSON.stringify(m)).length,0);"
        "console.log(kind,months.length,tokens);}"
    )
    subprocess.run(["node", "-e", script], input=json.dumps(packets), text=True, check=True)


def joint_review_plans(path, export_ids=False):
    report = sys.stderr if export_ids else sys.stdout
    Flight = namedtuple("Flight", "delay identifier month carrier")
    with path.open(encoding="utf-8", newline="") as stream:
        flights = [Flight(int(r["arr_delay"]), int(r["rownames"]), int(r["month"]), r["carrier"])
                   for r in csv.DictReader(stream) if r["arr_delay"] and int(r["arr_delay"]) >= 15]
    flights.sort(key=lambda row: (-row.delay, row.identifier))
    totals = Counter()
    for delay, _, month, carrier in flights:
        totals[month] += delay
        totals[carrier] += delay
    targets = {group: (minutes + 1) // 2 for group, minutes in totals.items()}

    # Fixed certificate for the digest-pinned data. Only nonnegative weights are valid.
    weights = dict(enumerate([3538, 3943, 2099, 1753, 2099, 0, 44, 2376, 542, 5524, 7140, 3131], start=1))
    weights.update({"9E": 7532, "AA": 9215, "AS": 8636, "B6": 9529, "DL": 8773, "EV": 7956,
                    "F9": 7363, "FL": 7796, "HA": 3994, "MQ": 10096, "OO": 6369, "UA": 10101,
                    "US": 12394, "VX": 6579, "WN": 7705, "YV": 7576})
    assert weights.keys() == targets.keys() and min(weights.values()) >= 0
    scale = 1_000_000
    required_credit = sum(target * weights[group] for group, target in targets.items())
    excess_credit = sum(max(0, row.delay * (weights[row.month] + weights[row.carrier]) - scale)
                        for row in flights)
    lower_bound = (required_credit - excess_credit + scale - 1) // scale
    print(f"Joint lower bound: {lower_bound} reviews (required credit {required_credit}, "
          f"excess credit {excess_credit}, scale {scale})", file=report)

    plans = (("month", "carrier"), ("carrier", "month"), ("weighted", "month", "carrier"))
    for order in plans:
        if export_ids and order[0] != "weighted":
            continue
        chosen, covered = set(), Counter()
        sizes = []
        for dimension in order:
            for row in flights:
                if row.identifier in chosen:
                    continue
                if dimension == "weighted":
                    select = row.delay * (weights[row.month] + weights[row.carrier]) > scale
                else:
                    group = getattr(row, dimension)
                    select = covered[group] < targets[group]
                if select:
                    chosen.add(row.identifier)
                    covered[row.month] += row.delay
                    covered[row.carrier] += row.delay
            sizes.append(len(chosen))
            if dimension == "weighted":
                unmet = sum(covered[g] < target for g, target in targets.items())
                print(f"Weighted seed before repair: {unmet} unmet targets out of {len(targets)}", file=report)

        for delay, identifier, month, carrier in reversed(flights):
            if (identifier in chosen and covered[month] - delay >= targets[month]
                    and covered[carrier] - delay >= targets[carrier]):
                chosen.remove(identifier)
                covered[month] -= delay
                covered[carrier] -= delay

        check = Counter()
        for delay, identifier, month, carrier in flights:
            if identifier in chosen:
                check[month] += delay
                check[carrier] += delay
        assert all(check[group] >= target for group, target in targets.items())
        assert all(check[row.month] - row.delay < targets[row.month]
                   or check[row.carrier] - row.delay < targets[row.carrier]
                   for row in flights if row.identifier in chosen)
        if order[0] == "weighted":
            print(f"Weighted seed: {sizes[0]} initial, {sizes[1]} after monthly deficits, "
                  f"{sizes[2]} covering both, {len(chosen)} after pruning", file=report)
            if export_ids:
                print(json.dumps(sorted(chosen), separators=(",", ":")))
        else:
            print(f"{order[0]} first: {sizes[0]} initial, {sizes[1]} covering both, {len(chosen)} after pruning")


def reversal_packet(path, thresholds):
    scheduled = defaultdict(Counter)
    missing = defaultdict(Counter)
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            carrier = row["carrier"]
            route = row["origin"], row["dest"]
            scheduled[carrier][route] += 1
            missing[carrier][route] += row["dep_time"] == ""

    print("minimum scheduled flights per carrier on each route | eligible pairs | all reversed pairs")
    for minimum in thresholds:
        eligible = 0
        reversed_pairs = []
        for a, b in combinations(sorted(scheduled), 2):
            shared = scheduled[a].keys() & scheduled[b].keys()
            routes = [r for r in shared if min(scheduled[a][r], scheduled[b][r]) >= minimum]
            if not routes:
                continue
            eligible += 1
            pooled = [Fraction(sum(missing[c][r] for r in routes), sum(scheduled[c][r] for r in routes))
                      for c in (a, b)]
            # Both standardized rates have the same denominator.
            weighted_difference = sum((scheduled[a][r] + scheduled[b][r]) *
                                      (Fraction(missing[a][r], scheduled[a][r]) -
                                       Fraction(missing[b][r], scheduled[b][r])) for r in routes)
            if (pooled[0] - pooled[1]) * weighted_difference < 0:
                reversed_pairs.append(f"{a}/{b}")
        print(f"{minimum} | {eligible} | " + ", ".join(reversed_pairs))


def departure_clock_minutes(raw):
    hour, minute = divmod(int(raw), 100)
    if not (0 <= hour < 24 and minute < 60 or hour == 24 and minute == 0):
        raise ValueError(f"Invalid departure clock: {raw}")
    return hour * 60 + minute


def clock_exception_groups(path, selected=None):
    exceptions = defaultdict(list)
    with path.open(newline="", encoding="utf-8") as stream:
        for row in csv.DictReader(stream):
            key = row["carrier"], int(row["month"])
            if selected is not None and key != selected:
                continue
            ids = exceptions[key]
            if not row["dep_delay"]:
                continue
            difference = departure_clock_minutes(row["dep_time"]) - departure_clock_minutes(row["sched_dep_time"])
            estimate = (difference + 720) % 1440 - 720
            correction = int(row["dep_delay"]) - estimate
            if correction == 1440:
                ids.append(int(row["rownames"]))
            elif correction != 0:
                raise ValueError(f"Unsupported clock correction for flight {row['rownames']}")
    return {key: sorted(ids) for key, ids in sorted(exceptions.items())}


def clock_exception_ids(path, carrier, month):
    groups = clock_exception_groups(path, (carrier, month))
    if not groups:
        raise ValueError(f"No flights for {carrier} in month {month}")
    return groups[carrier, month]


def replay(path, transitions=False, threshold_packets=False, joint_review_plan=False, joint_review_ids=False, reversal_thresholds=None, clock_group=None, all_clock_groups=False):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42":
            raise ValueError("Unexpected flights.csv digest")
    if clock_group or all_clock_groups:
        if all_clock_groups:
            packet = [[carrier, month, ids] for (carrier, month), ids in clock_exception_groups(path).items()]
        else:
            carrier, month = clock_group
            packet = clock_exception_ids(path, carrier, int(month))
        sys.stdout.buffer.write(json.dumps(packet, separators=(",", ":")).encode("ascii") + b"\n")
        return
    if reversal_thresholds:
        reversal_packet(path, reversal_thresholds)
        return
    if joint_review_plan or joint_review_ids:
        joint_review_plans(path, export_ids=joint_review_ids)
        return
    if threshold_packets:
        threshold_packet_sizes(path)
        return
    daily = {}
    scheduled_days = Counter()
    totals = Counter()
    paired = Counter()
    strict_pairs = Counter()
    boundary = Counter()
    daily_margins = {}
    with path.open(newline="", encoding="utf-8") as stream:
        for row in csv.DictReader(stream):
            if transitions:
                dep, arr = row["dep_delay"], row["arr_delay"]
                if dep and arr:
                    dep, arr = int(dep), int(arr)
                    late_dep, late_arr = dep >= 15, arr >= 15
                    strict_pairs[dep > 15, arr > 15] += 1
                    boundary["changed"] += dep == 15 or arr == 15
                    boundary["left_recovery"] += dep == 15 and arr < 15
                    boundary["entered_recovery"] += dep > 15 and arr == 15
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
            key = (carrier, row["year"], row["month"], row["day"])
            scheduled_days[key] += 1
            if row["arr_delay"]:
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
        print(f"Strictly over 15 minutes: late to on time {strict_pairs[True, False]}, "
              f"on time to late {strict_pairs[False, True]}, late both {strict_pairs[True, True]}, "
              f"on time both {strict_pairs[False, False]}")
        print(f"Pairs changing category: {boundary['changed']}; "
              f"left recovery: {boundary['left_recovery']}; entered recovery: {boundary['entered_recovery']}")
        return
    unobserved_days = scheduled_days.keys() - daily.keys()
    print(f"Scheduled carrier-days: {len(scheduled_days)}, with observed delays {len(daily)}, "
          f"without observed delays {len(unobserved_days)} "
          f"({sum(scheduled_days[key] for key in unobserved_days)} scheduled flights)")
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
    # Rank 1 has the lowest late rate. Equal rates share a rank.
    for carrier, (low, high) in bounds.items():
        rivals = [limits for other, limits in bounds.items() if other != carrier]
        best = 1 + sum(rival_high < low for _, rival_high in rivals)
        worst = 1 + sum(rival_low < high for rival_low, _ in rivals)
        print(f"On-time rank bounds: {carrier} {best} to {worst}")
    shared_crossings = []
    strict = reversible = touching = 0
    for a, b in combinations(rates, 2):
        low_a, high_a = bounds[a]
        low_b, high_b = bounds[b]
        gap_at_zero = low_a - low_b
        gap_at_one = high_a - high_b
        if gap_at_zero and high_a > low_b and high_b > low_a:
            lower, higher = (a, b) if low_a < low_b else (b, a)
            gap_in_flights = abs(gap_at_zero) * totals[lower]
            needed = gap_in_flights.numerator // gap_in_flights.denominator + 1
            print(f"Minimum missing arrivals assigned late: {lower} above {higher}: {needed}")
        if gap_at_zero * gap_at_one < 0:
            probability = gap_at_zero / (gap_at_zero - gap_at_one)
            shared_crossings.append((probability, a, b))
        if high_a < low_b or high_b < low_a:
            strict += 1
        elif high_a > low_b and high_b > low_a:
            reversible += 1
        else:
            touching += 1
        if (rates[a][0] - rates[b][0]) * (rates[a][1] - rates[b][1]) < 0:
            print(f"Ranking reversal: {a}, {b}")
    print(f"Shared missing-flight late probability: {len(shared_crossings)} pairs reverse")
    for probability, a, b in sorted(shared_crossings):
        print(f"  {a}, {b}: tie at {probability} ({float(probability):.2%})")
    cuts = sorted({Fraction(0), Fraction(1)} | {p for p, _, _ in shared_crossings})
    # Between adjacent crossings every pair keeps its order. At a crossing ties share a rank.
    probes = sorted(set(cuts) | {(left + right) / 2 for left, right in zip(cuts, cuts[1:])})
    rank_paths = {carrier: [] for carrier in bounds}
    for probability in probes:
        expected = {c: low + probability * (high - low) for c, (low, high) in bounds.items()}
        for carrier, rate in expected.items():
            rank_paths[carrier].append(1 + sum(other < rate for other in expected.values()))
    for carrier, ranks in rank_paths.items():
        endpoints = ranks[0], ranks[-1]
        if min(ranks) < min(endpoints) or max(ranks) > max(endpoints):
            print(f"Interior rank outside endpoints: {carrier} endpoints {endpoints}, "
                  f"full range {min(ranks)} to {max(ranks)}")
    print(f"All-record comparisons: {strict} fixed strict orders, "
          f"{reversible} admit both strict orders, {touching} other (tie possible)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--threshold-packets", action="store_true",
                      help="Count monthly delay packet tokens using js-tiktoken o200k_base.")
    mode.add_argument("--transitions", action="store_true",
                        help="Count paired departure and arrival outcomes at the 15-minute threshold.")
    mode.add_argument("--joint-review-plan", action="store_true",
                      help="Compare and prune month-first and carrier-first delay review plans.")
    mode.add_argument("--joint-review-ids", action="store_true",
                      help="Print the weighted plan as a JSON array of numeric CSV row IDs, with diagnostics on stderr.")
    mode.add_argument("--reversal-packet", metavar="MIN", type=int, nargs="+",
                      help="Print shared-route reversal pairs for each minimum scheduled flight count.")
    mode.add_argument("--clock-exception-ids", nargs=2, metavar=("CARRIER", "MONTH"),
                      help="Return departure IDs whose nearest clock estimate is one day low.")
    mode.add_argument("--all-clock-exception-ids", action="store_true",
                      help="Return [carrier,month,IDs] for every scheduled group in one CSV scan.")
    args = parser.parse_args()
    if args.reversal_packet and min(args.reversal_packet) < 1:
        parser.error("--reversal-packet requires positive minimum counts")
    try:
        replay(args.flights, args.transitions, args.threshold_packets, args.joint_review_plan, args.joint_review_ids,
               args.reversal_packet, args.clock_exception_ids, args.all_clock_exception_ids)
    except ValueError as error:
        parser.exit(1, f"{error}\n")
