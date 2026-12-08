"""Replay eight single-worker outages using the pinned nycflights13 export."""
import argparse
import csv
import hashlib
import io
import json
from collections import Counter
from pathlib import Path

PIN = "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
WORKERS = tuple(range(8))


def hash_value(text):
    return int.from_bytes(hashlib.sha256(text.encode("ascii")).digest(), "big")


def summarize(counts, original, recovered, lost, live):
    moved = [tail for tail in counts if recovered[tail] != original[tail]]
    loads = dict.fromkeys(live, 0)
    for tail, rows in counts.items():
        loads[recovered[tail]] += rows
    return {
        "movedAircraft": len(moved),
        "movedFromSurvivors": sum(original[t] != lost for t in moved),
        "movedRows": sum(counts[t] for t in moved),
        "workerRows": loads,
        "peakRows": max(loads.values()),
    }


def replay(counts, estimates=None):
    weights = counts if estimates is None else estimates
    hashes = {tail: hash_value(tail) for tail in counts}
    rankings = {
        tail: sorted(WORKERS, key=lambda w: hash_value(f"{tail}/{w}"), reverse=True)
        for tail in counts
    }
    modulo = {tail: WORKERS[h % len(WORKERS)] for tail, h in hashes.items()}
    rendezvous = {tail: order[0] for tail, order in rankings.items()}
    outages = []
    for lost in WORKERS:
        live = tuple(w for w in WORKERS if w != lost)
        mod_after = {tail: live[h % len(live)] for tail, h in hashes.items()}
        hash_after = {
            tail: order[1] if order[0] == lost else order[0]
            for tail, order in rankings.items()
        }
        balanced = {t: w for t, w in rendezvous.items() if w != lost}
        loads = dict.fromkeys(live, 0)
        fixed_rows = Counter()
        for tail, worker in balanced.items():
            fixed_rows[worker] += counts[tail]
            loads[worker] += weights[tail]
        lower_bound = max(max(fixed_rows.values(), default=0), (sum(counts.values()) + len(live) - 1) // len(live))
        displaced = sorted(counts.keys() - balanced.keys(), key=lambda t: (-weights[t], t))
        for tail in displaced:
            worker = min(live, key=loads.__getitem__)
            balanced[tail] = worker
            loads[worker] += weights[tail]
        outages.append({
            "missingWorker": lost,
            "modulo": summarize(counts, modulo, mod_after, lost, live),
            "rendezvous": summarize(counts, rendezvous, hash_after, lost, live),
            "loadAware": summarize(counts, rendezvous, balanced, lost, live),
            "loadAwareLowerBound": lower_bound,
        })
    return {"aircraft": len(counts), "flightRows": sum(counts.values()), "outages": outages}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights_csv", type=Path)
    parser.add_argument("--prior-month", action="store_true",
                        help="plan February through December outages using prior-month row counts")
    args = parser.parse_args()
    try:
        data = args.flights_csv.read_bytes()
        if hashlib.sha256(data).hexdigest() != PIN:
            raise ValueError("flights CSV differs from the pinned SHA-256")
        with io.TextIOWrapper(io.BytesIO(data), encoding="utf-8", newline="") as stream:
            months = [Counter() for _ in range(12)]
            for row in csv.DictReader(stream):
                if row["tailnum"]:
                    months[int(row["month"]) - 1][row["tailnum"]] += 1
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    if args.prior_month:
        results = []
        for index in range(1, len(months)):
            counts = months[index]
            prior = months[index - 1]
            weights = {tail: prior.get(tail, 1) for tail in counts}
            actual = replay(counts)
            forecast = replay(counts, weights)
            for exact, estimated in zip(actual["outages"], forecast["outages"]):
                results.append({
                    "month": index + 1,
                    "missingWorker": exact["missingWorker"],
                    "newToPriorMonth": len(counts.keys() - prior.keys()),
                    "movedAircraft": exact["rendezvous"]["movedAircraft"],
                    "hashPeakRows": exact["rendezvous"]["peakRows"],
                    "priorMonthPeakRows": estimated["loadAware"]["peakRows"],
                    "knownCountsPeakRows": exact["loadAware"]["peakRows"],
                    "lowerBound": exact["loadAwareLowerBound"],
                })
        report = {"outages": results}
    else:
        report = replay(sum(months, Counter()))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
