"""Size a uniform sample without replacement to encounter at least one wrong answer."""
import argparse
from hashlib import sha256
import json
from math import comb
from pathlib import Path
from random import SystemRandom


def minimum_checks(population, errors, confidence, max_missing=0):
    if not 1 <= errors <= population:
        raise ValueError("Expected 1 <= minimum errors <= population")
    if not 1 <= confidence <= 100:
        raise ValueError("Confidence must be an integer percentage from 1 to 100")
    if not 0 <= max_missing < errors:
        raise ValueError("Maximum missing reviews must be nonnegative and below the minimum error count")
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

    lo, hi = 0, 1
    while not sufficient(hi):
        lo, hi = hi, min(certain, 2 * hi)
    while lo + 1 < hi:
        middle = (lo + hi) // 2
        if sufficient(middle):
            hi = middle
        else:
            lo = middle
    return hi


def draw_ids(raw, population, count):
    ids = json.loads(raw.decode("utf-8-sig"))
    if not isinstance(ids, list) or len(ids) != population:
        raise ValueError("Expected one roster ID per population item")
    if not all(isinstance(key, str) and key.strip() for key in ids):
        raise ValueError("Expected nonblank string roster IDs")
    if len(set(ids)) != population:
        raise ValueError("Repeated roster ID")
    positions = sorted(SystemRandom().sample(range(population), count))
    return dict(rosterSha256=sha256(raw).hexdigest(), selectedIds=[ids[i] for i in positions])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("population", type=int, help="number of distinct reviewable items")
    parser.add_argument("--min-errors", required=True, type=int, help="assumed minimum number of wrong items")
    parser.add_argument("--confidence", required=True, type=int, help="target detection probability in percent")
    parser.add_argument("--max-missing", type=int, default=0,
                        help="maximum sampled reviews that can be lost, including errors")
    parser.add_argument("--draw-from", type=Path, metavar="IDS.json",
                        help="draw distinct IDs uniformly from an ordered JSON array of strings")
    args = parser.parse_args()
    try:
        count = minimum_checks(args.population, args.min_errors, args.confidence, args.max_missing)
        report = dict(population=args.population, minimumErrors=args.min_errors,
                      confidencePercent=args.confidence, sampleSize=count)
        if args.max_missing:
            report["maxMissing"] = args.max_missing
        if args.draw_from is not None:
            report.update(draw_ids(args.draw_from.read_bytes(), args.population, count))
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print(json.dumps(report))
