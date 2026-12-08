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


def replay(counts):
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
        for tail, worker in balanced.items():
            loads[worker] += counts[tail]
        lower_bound = max(max(loads.values()), (sum(counts.values()) + len(live) - 1) // len(live))
        displaced = sorted(counts.keys() - balanced.keys(), key=lambda t: (-counts[t], t))
        for tail in displaced:
            worker = min(live, key=loads.__getitem__)
            balanced[tail] = worker
            loads[worker] += counts[tail]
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
    args = parser.parse_args()
    try:
        data = args.flights_csv.read_bytes()
        if hashlib.sha256(data).hexdigest() != PIN:
            raise ValueError("flights CSV differs from the pinned SHA-256")
        with io.TextIOWrapper(io.BytesIO(data), encoding="utf-8", newline="") as stream:
            counts = Counter(row["tailnum"] for row in csv.DictReader(stream) if row["tailnum"])
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(replay(counts), indent=2))


if __name__ == "__main__":
    main()
