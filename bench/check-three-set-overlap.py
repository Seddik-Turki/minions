"""Bound a three-set union from counts in one population and time window."""
import argparse
import json


def overlap_bounds(sizes, pairs, population=None):
    a, b, c = sizes
    ab, ac, bc = pairs
    counts = (*sizes, *pairs) if population is None else (*sizes, *pairs, population)
    if any(n < 0 for n in counts):
        raise ValueError("counts must be nonnegative")
    base = a + b + c - ab - ac - bc
    low = max(0, ab + ac - a, ab + bc - b, ac + bc - c)
    high = min(ab, ac, bc)
    if population is not None:
        high = min(high, population - base)
    if low > high:
        raise ValueError("no assignment satisfies these counts")

    def witness(t):
        return {"union": base + t, "onlyA": a - ab - ac + t, "onlyB": b - ab - bc + t,
                "onlyC": c - ac - bc + t, "onlyAB": ab - t, "onlyAC": ac - t,
                "onlyBC": bc - t, "allThree": t}

    return {"minimum": witness(low), "maximum": witness(high)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sizes", required=True, type=int, nargs=3, metavar=("A", "B", "C"))
    parser.add_argument("--pairs", required=True, type=int, nargs=3, metavar=("AB", "AC", "BC"),
                        help="inclusive intersection sizes, counting members in all three sets")
    parser.add_argument("--population", type=int, help="total available distinct members")
    args = parser.parse_args()
    try:
        result = overlap_bounds(args.sizes, args.pairs, args.population)
    except ValueError as error:
        parser.exit(1, str(error) + "\n")
    print(json.dumps(result))
