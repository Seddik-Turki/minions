"""Size a uniform sample without replacement to encounter at least one wrong answer."""
import argparse
import json
from math import comb


def minimum_checks(population, errors, confidence):
    if not 1 <= errors <= population:
        raise ValueError("Expected 1 <= minimum errors <= population")
    if not 1 <= confidence <= 100:
        raise ValueError("Confidence must be an integer percentage from 1 to 100")
    certain = population - errors + 1
    if confidence == 100:
        return certain

    def sufficient(draws):
        # Count the smaller of subsets of draws or subsets of errors.
        small, large = sorted((errors, draws))
        return 100 * comb(population - large, small) <= (100 - confidence) * comb(population, small)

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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("population", type=int, help="number of distinct reviewable items")
    parser.add_argument("--min-errors", required=True, type=int, help="assumed minimum number of wrong items")
    parser.add_argument("--confidence", required=True, type=int, help="target detection probability in percent")
    args = parser.parse_args()
    try:
        count = minimum_checks(args.population, args.min_errors, args.confidence)
    except ValueError as exc:
        parser.error(str(exc))
    print(json.dumps(dict(population=args.population, minimumErrors=args.min_errors,
                          confidencePercent=args.confidence, sampleSize=count)))
