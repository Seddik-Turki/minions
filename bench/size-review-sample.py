"""Size a uniform sample without replacement to encounter at least one wrong answer."""
import argparse
from hashlib import sha256
import json
from math import comb
from pathlib import Path
from random import SystemRandom


def capped_shares(draws, caps):
    """Fill providers to a common level, stopping at each provider's capacity."""
    if draws > sum(caps):
        raise ValueError("Draw exceeds provider capacity")
    lo, hi = 0, draws
    while lo < hi:
        level = (lo + hi + 1) // 2
        if sum(min(cap, level) for cap in caps) <= draws:
            lo = level
        else:
            hi = level - 1
    shares = [min(cap, lo) for cap in caps]
    left = draws - sum(shares)
    for i, cap in enumerate(caps):
        if not left:
            break
        if shares[i] < cap:
            shares[i] += 1
            left -= 1
    return shares


def validate_target(population, errors, confidence):
    if not 1 <= errors <= population:
        raise ValueError("Expected 1 <= minimum errors <= population")
    if not 1 <= confidence <= 100:
        raise ValueError("Confidence must be an integer percentage from 1 to 100")


def two_provider_overlap(population, errors, confidence, total, caps):
    validate_target(population, errors, confidence)
    if total < 1 or len(caps) != 2:
        raise ValueError("A positive review budget and two providers are required")
    shares = capped_shares(total, [min(population, cap) for cap in caps])
    a, b = shares
    placements = comb(population, errors)
    miss_a_or_b = comb(population-a, errors) + comb(population-b, errors)

    def sufficient(overlap):
        missed = miss_a_or_b - comb(population-total+overlap, errors)
        return 100 * missed <= (100-confidence) * placements

    lo, hi = max(0, total-population), min(a, b)
    if not sufficient(hi):
        raise ValueError("Review budget cannot meet the target after one provider loss")
    while lo < hi:
        mid = (lo + hi) // 2
        if sufficient(mid):
            hi = mid
        else:
            lo = mid + 1
    return shares, lo


def minimum_checks(population, errors, confidence, max_missing=0, workers=None, *, caps=None):
    validate_target(population, errors, confidence)
    if not 0 <= max_missing < errors:
        raise ValueError("Maximum missing reviews must be nonnegative and below the minimum error count")
    if workers is not None:
        if workers < 2 or max_missing:
            raise ValueError("One-worker loss requires at least two workers and no separate missing-row allowance")
        placements = comb(population, errors)

        def survives(draws):
            unseen = population - draws
            zero = comb(unseen, errors)
            if caps is None:
                width, extra = divmod(draws, workers)
                hidden = zero + (workers - extra) * (comb(unseen + width, errors) - zero)
                if extra:
                    hidden += extra * (comb(unseen + width + 1, errors) - zero)
            else:
                hidden = zero + sum(comb(unseen + s, errors) - zero for s in capped_shares(draws, caps))
            return 100 * hidden <= (100 - confidence) * placements

        limit = population if caps is None else min(population, sum(caps))
        if not survives(limit):
            raise ValueError("Target cannot be met after one outage within the available capacity")
        return first_sufficient(limit, survives)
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


def draw_ids(raw, population, count, workers=None, *, slots=None, shares=None, overlap=0):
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
        start = 0
        for index, (provider, members) in enumerate(slots.items()):
            if shares is None:
                share = positions[index::len(slots)]
            else:
                if index == 1:
                    start -= overlap
                share = positions[start:start + shares[index]]
                start += shares[index]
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
    parser.add_argument("--worker-cap", type=int, metavar="ROWS",
                        help="maximum reviews per worker in a --worker-provider dispatch")
    parser.add_argument("--total-reviews", type=int, metavar="COUNT",
                        help="use exactly this many reviews across two providers, maximizing distinct IDs")
    args = parser.parse_args()
    try:
        slots = provider_slots(args.worker_provider) if args.worker_provider else None
        groups = len(slots) if slots else args.one_worker_loss
        caps = None
        if args.worker_cap is not None:
            if not slots or args.worker_cap < 1:
                raise ValueError("--worker-cap requires --worker-provider and a positive row limit")
            caps = [len(members) * args.worker_cap for members in slots.values()]
        shares = None
        overlap = 0
        if args.total_reviews is not None:
            if not slots or len(slots) != 2:
                raise ValueError("--total-reviews requires exactly two distinct --worker-provider names")
            shares, overlap = two_provider_overlap(args.population, args.min_errors, args.confidence,
                                                   args.total_reviews, caps or [args.population]*2)
            count = args.total_reviews - overlap
        else:
            count = minimum_checks(args.population, args.min_errors, args.confidence, args.max_missing,
                                   workers=groups, caps=caps)
        report = dict(population=args.population, minimumErrors=args.min_errors,
                      confidencePercent=args.confidence, sampleSize=count)
        if args.max_missing:
            report["maxMissing"] = args.max_missing
        if args.one_worker_loss is not None:
            report["oneWorkerLossOf"] = args.one_worker_loss
        if slots:
            report["workerProviders"] = args.worker_provider
        if caps is not None:
            report["workerCap"] = args.worker_cap
            if shares is None:
                shares = capped_shares(count, caps)
        if shares is not None:
            report["providerReviews"] = dict(zip(slots, shares))
        if args.total_reviews is not None:
            report.update(totalReviews=args.total_reviews, sharedIdsCount=overlap)
        if args.draw_from is not None:
            report.update(draw_ids(args.draw_from.read_bytes(), args.population, count, args.one_worker_loss,
                                   slots=slots, shares=shares, overlap=overlap))
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print(json.dumps(report))
