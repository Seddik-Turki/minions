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


def audit(months, depth=20, target=10, batch_size=1):
    if batch_size < 1:
        raise ValueError("batch size must be positive")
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

    rounds = 0

    def recount(batch):
        nonlocal cells, rounds
        before = cells
        for tail in batch:
            exact[tail] = observed[tail]
            for weights, report in zip(months, named):
                if tail not in report:
                    exact[tail] += weights.get(tail, 0)
                    cells += 1
        if cells > before:
            rounds += 1

    recount(ranked(observed)[:target])
    if len(exact) < target:
        raise ValueError("Too few named candidates for the requested rank")
    queue = sorted(candidates - exact.keys(), key=lambda key: (-upper[key], key))
    for start in range(0, len(queue), batch_size):
        cutoff = abs(exact[ranked(exact)[target - 1]])
        batch = [tail for tail in queue[start:start + batch_size] if upper[tail] >= cutoff]
        if not batch:
            break
        recount(batch)
    winners = ranked(exact)[:target]
    cutoff = abs(exact[winners[-1]])
    return {"namedCounts": sum(map(len, named)), "omissionBounds": 2 * len(named),
            "candidates": len(candidates), "recounted": len(exact), "recountCells": cells,
            "batchSize": batch_size, "recountRounds": rounds,
            "allCandidateRecountCells": sum(len(candidates - report.keys()) for report in named),
            "unseenBound": unseen, "cutoff": cutoff, "certified": cutoff > unseen,
            "candidateTop": winners}


def batch_frontier(months, baseline):
    # Once all remaining candidates fit together, larger batches are identical.
    max_batch = max(1, baseline["candidates"] - len(baseline["candidateTop"]))
    sizes = defaultdict(list)
    for batch in range(1, max_batch + 1):
        result = audit(months, batch_size=batch)
        if not result["certified"] or result["candidateTop"] != baseline["candidateTop"]:
            raise ValueError(f"Different or uncertified top ten at batch size {batch}")
        sizes[result["recountRounds"], result["recountCells"]].append(batch)
    frontier = []
    best_cells = None
    for (rounds, cells), batches in sorted(sizes.items()):
        if best_cells is None or cells < best_cells:
            frontier.append({"rounds": rounds, "values": cells, "batchSizes": batches})
            best_cells = cells
    return {"maxDistinctBatchSize": max_batch, "frontier": frontier}


def omission_sensitivity(months):
    rows = []
    for index in range(len(months)):
        subset = months[:index] + months[index + 1:]
        baseline = audit(subset)
        row = {"omittedMonth": index + 1, "subsetCertified": baseline["certified"]}
        if baseline["certified"]:
            # The frontier is ordered by rounds, then by values.
            fastest = batch_frontier(subset, baseline)["frontier"][0]
            batch = min(fastest["batchSizes"])
            full = audit(months, batch_size=batch)
            row.update(batchSize=batch, fullYearRounds=full["recountRounds"],
                       fullYearValues=full["recountCells"], fullYearCertified=full["certified"])
        rows.append(row)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    parser.add_argument("planes", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--omit-month", action="store_true",
                      help="select batch sizes on eleven monthly reports and replay on all twelve")
    mode.add_argument("--batch-frontier", action="store_true",
                      help="compare round and value counts for every distinct fixed batch size")
    mode.add_argument("--batch-size", type=int, default=1,
                        help="maximum candidates per follow-up after the initial top-ten recount")
    args = parser.parse_args()
    if args.batch_size < 1:
        parser.error("--batch-size must be positive")
    for path, digest in [(args.flights, "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"),
                         (args.planes, "95a3cd5a64dc1c4ae0c002e6aec457084455ea5835d73368114285f79a66a65c")]:
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            parser.error(f"Expected the pinned CSV at {path}")
    months = monthly_weights(args.flights, args.planes)
    result = audit(months, batch_size=args.batch_size)
    annual = Counter()
    for weights in months:
        annual.update(weights)
    assert result["certified"] and result["candidateTop"] == ranked(annual)[:10]
    if args.batch_frontier:
        result = batch_frontier(months, result)
    elif args.omit_month:
        result = omission_sensitivity(months)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
