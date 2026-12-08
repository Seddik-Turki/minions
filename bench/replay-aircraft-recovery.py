"""Replay eight single-worker outages using the pinned nycflights13 export."""
import argparse
import base64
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


def recover(original, weights, lost, live):
    assigned = {tail: w for tail, w in original.items() if w != lost}
    loads = dict.fromkeys(live, 0)
    for tail, worker in assigned.items():
        loads[worker] += weights[tail]
    for tail in sorted(original.keys() - assigned.keys(), key=lambda t: (-weights[t], t)):
        worker = min(live, key=loads.__getitem__)
        assigned[tail] = worker
        loads[worker] += weights[tail]
    return assigned


def pack_capped_history(roster, weights):
    body = bytearray((len(roster) + 1) // 2)
    for index, tail in enumerate(roster):
        body[index // 2] |= min(weights[tail], 15) << (4 * (index % 2))
    return bytes(body)


def history_packets(counts, prior):
    roster = sorted(counts)
    weights = {tail: prior.get(tail, 1) for tail in roster}
    values = list(weights.values())
    capped = pack_capped_history(roster, weights)
    overflow = bytes(value - 15 for value in values if value >= 15)
    return {
        "monthRosterSize": len(roster),
        "exactList": values,
        "exactBase64": base64.b64encode(bytes(values)).decode("ascii"),
        "cappedBase64": base64.b64encode(capped).decode("ascii"),
        "exactOverflowBase64": base64.b64encode(capped + overflow).decode("ascii"),
    }


def replay(counts, prior_weights=None, *, include_displaced_bound=False, capacity_witnesses=False):
    hashes = {tail: hash_value(tail) for tail in counts}
    rankings = {
        tail: sorted(WORKERS, key=lambda w: hash_value(f"{tail}/{w}"), reverse=True)
        for tail in counts
    }
    modulo = {tail: WORKERS[h % len(WORKERS)] for tail, h in hashes.items()}
    rendezvous = {tail: order[0] for tail, order in rankings.items()}
    forecasts = {}
    if prior_weights is not None:
        roster = sorted(counts)
        body = pack_capped_history(roster, prior_weights)
        forecasts = {
            "priorMonthPeakRows": prior_weights,
            "rosterOnlyPeakRows": dict.fromkeys(roster, 1),
            "cappedHistoryPeakRows": {
                tail: (body[i // 2] >> (4 * (i % 2))) & 15 for i, tail in enumerate(roster)
            },
        }
    outages = []
    for lost in WORKERS:
        live = tuple(w for w in WORKERS if w != lost)
        mod_after = {tail: live[h % len(live)] for tail, h in hashes.items()}
        hash_after = {
            tail: order[1] if order[0] == lost else order[0]
            for tail, order in rankings.items()
        }
        balanced = recover(rendezvous, counts, lost, live)
        fixed_rows = Counter()
        for tail, worker in rendezvous.items():
            if worker != lost:
                fixed_rows[worker] += counts[tail]
        lower_bound = max(max(fixed_rows.values(), default=0), (sum(counts.values()) + len(live) - 1) // len(live))
        result = {
            "missingWorker": lost,
            "modulo": summarize(counts, modulo, mod_after, lost, live),
            "rendezvous": summarize(counts, rendezvous, hash_after, lost, live),
            "loadAware": summarize(counts, rendezvous, balanced, lost, live),
            "loadAwareLowerBound": lower_bound,
        }
        if include_displaced_bound or capacity_witnesses:
            largest = max((counts[t] for t, owner in rendezvous.items() if owner == lost), default=0)
            result["displacedCaseLowerBound"] = largest + min(fixed_rows[w] for w in live)
            cap = max(lower_bound, result["displacedCaseLowerBound"])
            if capacity_witnesses and result["loadAware"]["peakRows"] > cap:
                loads = {w: fixed_rows[w] for w in live}
                moves = {}
                displaced = (t for t, owner in rendezvous.items() if owner == lost)
                for case in sorted(displaced, key=lambda t: (-counts[t], t)):
                    destination = next((w for w in live if loads[w] + counts[case] <= cap), None)
                    if destination is None:
                        result["capacityWitness"] = None
                        break
                    moves[case] = destination
                    loads[destination] += counts[case]
                else:
                    result["capacityWitness"] = {"cap": cap, "moves": moves, "workerRows": loads}
        for key, weights in forecasts.items():
            assignment = recover(rendezvous, weights, lost, live)
            result[key] = summarize(counts, rendezvous, assignment, lost, live)["peakRows"]
        outages.append(result)
    return {"aircraft": len(counts), "flightRows": sum(counts.values()), "outages": outages}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights_csv", type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--history-packets", action="store_true",
                       help="export four payload encodings for each prior-month forecast")
    modes.add_argument("--prior-month", action="store_true",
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
    if args.history_packets:
        report = {"months": [
            {"month": i + 1, **history_packets(months[i], months[i - 1])}
            for i in range(1, len(months))
        ]}
    elif args.prior_month:
        results = []
        for index in range(1, len(months)):
            counts = months[index]
            prior = months[index - 1]
            weights = {tail: prior.get(tail, 1) for tail in counts}
            for exact in replay(counts, weights)["outages"]:
                results.append({
                    "month": index + 1,
                    "missingWorker": exact["missingWorker"],
                    "newToPriorMonth": len(counts.keys() - prior.keys()),
                    "movedAircraft": exact["rendezvous"]["movedAircraft"],
                    "hashPeakRows": exact["rendezvous"]["peakRows"],
                    "priorMonthPeakRows": exact["priorMonthPeakRows"],
                    "rosterOnlyPeakRows": exact["rosterOnlyPeakRows"],
                    "cappedHistoryPeakRows": exact["cappedHistoryPeakRows"],
                    "knownCountsPeakRows": exact["loadAware"]["peakRows"],
                    "lowerBound": exact["loadAwareLowerBound"],
                })
        report = {"outages": results}
    else:
        report = replay(sum(months, Counter()))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
