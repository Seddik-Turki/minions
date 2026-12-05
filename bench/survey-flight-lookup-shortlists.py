"""Replay an exact top-ten audit across monthly aircraft lookup shortlists."""
import argparse
import csv
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path


def monthly_weights(flights, planes):
    with planes.open(newline="", encoding="utf-8") as source:
        known = {row["tailnum"] for row in csv.DictReader(source) if row["year"]}
    totals = Counter()
    months = defaultdict(Counter)
    with flights.open(newline="", encoding="utf-8") as source:
        for row in csv.DictReader(source):
            origin, tail = row["origin"], row["tailnum"]
            if origin in ("JFK", "LGA"):
                totals[origin] += 1
                if tail and tail not in known:
                    months[int(row["month"])][tail, origin] += 1
    return [
        {tail: counts[tail, "JFK"] * totals["LGA"] - counts[tail, "LGA"] * totals["JFK"]
         for tail in {tail for tail, _ in counts}}
        for _, counts in sorted(months.items())
    ]


def ranked(weights):
    return sorted(weights, key=lambda tail: (-abs(weights[tail]), tail))


def audit(months, depth=20, target=10):
    named, limits = [], []
    for weights in months:
        order = ranked(weights)
        named.append({tail: weights[tail] for tail in order[:depth]})
        omitted = [weights[tail] for tail in order[depth:]]
        limits.append((min([0] + omitted), max([0] + omitted)))

    candidates = set().union(*named)
    observed, upper = {}, {}
    for tail in candidates:
        observed[tail] = sum(report.get(tail, 0) for report in named)
        missing = [limit for report, limit in zip(named, limits) if tail not in report]
        low = observed[tail] + sum(lo for lo, _ in missing)
        high = observed[tail] + sum(hi for _, hi in missing)
        upper[tail] = max(-low, high)
    unseen = max(-sum(lo for lo, _ in limits), sum(hi for _, hi in limits))

    exact = {}
    cells = 0

    def recount(tail):
        nonlocal cells
        exact[tail] = observed[tail]
        for weights, report in zip(months, named):
            if tail not in report:
                exact[tail] += weights.get(tail, 0)
                cells += 1

    for tail in ranked(observed)[:target]:
        recount(tail)
    if len(exact) < target:
        raise ValueError("Too few named candidates for the requested rank")
    for tail in sorted(candidates - exact.keys(), key=lambda key: (-upper[key], key)):
        if upper[tail] < abs(exact[ranked(exact)[target - 1]]):
            break
        recount(tail)
    winners = ranked(exact)[:target]
    cutoff = abs(exact[winners[-1]])
    return {"namedCounts": sum(map(len, named)), "omissionBounds": 2 * len(named),
            "candidates": len(candidates), "recounted": len(exact), "recountCells": cells,
            "allCandidateRecountCells": sum(len(candidates - report.keys()) for report in named),
            "unseenBound": unseen, "cutoff": cutoff, "certified": cutoff > unseen,
            "candidateTop": winners}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    parser.add_argument("planes", type=Path)
    args = parser.parse_args()
    for path, digest in [(args.flights, "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"),
                         (args.planes, "95a3cd5a64dc1c4ae0c002e6aec457084455ea5835d73368114285f79a66a65c")]:
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            parser.error(f"Expected the pinned CSV at {path}")
    months = monthly_weights(args.flights, args.planes)
    result = audit(months)
    annual = Counter()
    for weights in months:
        annual.update(weights)
    assert result["certified"] and result["candidateTop"] == ranked(annual)[:10]
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
