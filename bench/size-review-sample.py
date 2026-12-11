"""Size a uniform sample without replacement to encounter at least one wrong answer."""
import argparse
from hashlib import sha256
import json
from math import comb
from pathlib import Path
from random import SystemRandom


def minimum_checks(population, errors, confidence, max_missing=0, workers=None):
    if not 1 <= errors <= population:
        raise ValueError("Expected 1 <= minimum errors <= population")
    if not 1 <= confidence <= 100:
        raise ValueError("Confidence must be an integer percentage from 1 to 100")
    if not 0 <= max_missing < errors:
        raise ValueError("Maximum missing reviews must be nonnegative and below the minimum error count")
    if workers is not None:
        if workers < 2 or max_missing:
            raise ValueError("One-worker loss requires at least two workers and no separate missing-row allowance")
        placements = comb(population, errors)

        def survives(draws):
            unseen = population - draws
            width, extra = divmod(draws, workers)
            zero = comb(unseen, errors)
            hidden = zero + (workers - extra) * (comb(unseen + width, errors) - zero)
            if extra:
                hidden += extra * (comb(unseen + width + 1, errors) - zero)
            return 100 * hidden <= (100 - confidence) * placements

        if not survives(population):
            raise ValueError("Target cannot be met after one worker loss even with a full review")
        return first_sufficient(population, survives)
    certain = population - errors + max_missing + 1
    if confidence == 100:
        return certain

    def sufficient(draws):
        # Count the smaller of subsets of draws or subsets of errors.
        small, large = sorted((errors, draws))
        if small <= max_missing:
            return False
        # All hits can be hidden when at most max_missing errors land in the draw.
        hidden = sum(comb(large, hits) * comb(population - large, small - hits)
                     for hits in range(max(0, small + large - population), max_missing + 1))
        return 100 * hidden <= (100 - confidence) * comb(population, small)

    return first_sufficient(certain, sufficient)


def first_sufficient(limit, sufficient):
    lo, hi = 0, 1
    while not sufficient(hi):
        lo, hi = hi, min(limit, 2 * hi)
    while lo + 1 < hi:
        middle = (lo + hi) // 2
        if sufficient(middle):
            hi = middle
        else:
            lo = middle
    return hi


def provider_slots(names):
    slots = {}
    for worker, name in enumerate(names, 1):
        if not name or name != name.strip():
            raise ValueError("Expected a provider name without leading or trailing whitespace")
        slots.setdefault(name, []).append(worker)
    if len(slots) < 2:
        raise ValueError("One-provider loss requires at least two distinct providers")
    return slots


def draw_ids(raw, population, count, workers=None, *, slots=None):
    ids = json.loads(raw.decode("utf-8-sig"))
    if not isinstance(ids, list) or len(ids) != population:
        raise ValueError("Expected one roster ID per population item")
    if not all(isinstance(key, str) and key.strip() for key in ids):
        raise ValueError("Expected nonblank string roster IDs")
    if len(set(ids)) != population:
        raise ValueError("Repeated roster ID")
    positions = SystemRandom().sample(range(population), count)
    report = dict(rosterSha256=sha256(raw).hexdigest(), selectedIds=[ids[i] for i in sorted(positions)])
    if slots is not None:
        assignments = []
        for index, (provider, members) in enumerate(slots.items()):
            share = positions[index::len(slots)]
            for offset, worker in enumerate(members[:len(share)]):
                assignments.append({"worker": worker, "provider": provider,
                                    "ids": [ids[i] for i in share[offset::len(members)]]})
        report["assignments"] = sorted(assignments, key=lambda row: row["worker"])
    elif workers is not None:
        report["assignments"] = [
            {"worker": index + 1, "ids": [ids[i] for i in positions[index::workers]]}
            for index in range(min(workers, count))]
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("population", type=int, help="number of distinct reviewable items")
    parser.add_argument("--min-errors", required=True, type=int, help="assumed minimum number of wrong items")
    parser.add_argument("--confidence", required=True, type=int, help="target detection probability in percent")
    loss = parser.add_mutually_exclusive_group()
    loss.add_argument("--max-missing", type=int, default=0,
                        help="maximum sampled reviews that can be lost, including errors")
    loss.add_argument("--one-worker-loss", type=int, metavar="WORKERS",
                      help="protect against losing any one of this many balanced random worker assignments")
    loss.add_argument("--worker-provider", action="append", metavar="NAME",
                      help="protect against one provider loss; repeat once per worker in slot order")
    parser.add_argument("--draw-from", type=Path, metavar="IDS.json",
                        help="draw distinct IDs uniformly from an ordered JSON array of strings")
    args = parser.parse_args()
    try:
        slots = provider_slots(args.worker_provider) if args.worker_provider else None
        groups = len(slots) if slots else args.one_worker_loss
        count = minimum_checks(args.population, args.min_errors, args.confidence, args.max_missing, workers=groups)
        report = dict(population=args.population, minimumErrors=args.min_errors,
                      confidencePercent=args.confidence, sampleSize=count)
        if args.max_missing:
            report["maxMissing"] = args.max_missing
        if args.one_worker_loss is not None:
            report["oneWorkerLossOf"] = args.one_worker_loss
        if slots:
            report["workerProviders"] = args.worker_provider
        if args.draw_from is not None:
            report.update(draw_ids(args.draw_from.read_bytes(), args.population, count, args.one_worker_loss,
                                   slots=slots))
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print(json.dumps(report))
