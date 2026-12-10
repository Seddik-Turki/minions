"""Bound the longest streak across ordered worker slices, including missing replies."""

import argparse
import json
from pathlib import Path


def possible(size, leading, trailing, peak):
    if peak < max(leading, trailing) or peak > size:
        return False
    if peak == size:
        return leading == trailing == size
    if peak == max(leading, trailing):
        return leading + trailing + 1 <= size
    # A longer internal streak needs a separating failure at each end.
    return leading + peak + trailing + 2 <= size


def append_slice(carry, best, size, leading, trailing, peak):
    return (carry + size if leading == size else trailing), max(best, peak, carry + leading)


def bounds(rows):
    if not isinstance(rows, list):
        raise ValueError("Expected an ordered array of slices")
    lower = upper = (0, 0)
    for index, row in enumerate(rows, 1):
        if (not isinstance(row, list) or len(row) not in (1, 4)
                or any(type(value) is not int or value < 0 for value in row)):
            raise ValueError(f"Slice {index} requires [size] or [size, leading, trailing, peak] with nonnegative integers")
        size = row[0]
        if len(row) == 1:
            lower = append_slice(*lower, size, 0, 0, 0)
            upper = append_slice(*upper, size, size, size, size)
        else:
            if not possible(*row):
                raise ValueError(f"Slice {index} has impossible streak lengths")
            lower = append_slice(*lower, *row)
            upper = append_slice(*upper, *row)
    return lower[1], upper[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("slices", type=Path, help="JSON file with one row per slice in assignment order")
    parser.add_argument("--threshold", type=int, required=True)
    args = parser.parse_args()
    if args.threshold < 1:
        parser.error("--threshold must be positive")
    try:
        lower, upper = bounds(json.loads(args.slices.read_text(encoding="utf-8-sig")))
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
    verdict = "pass" if lower >= args.threshold else "fail" if upper < args.threshold else "unresolved"
    print(json.dumps({"lower": lower, "upper": upper, "threshold": args.threshold, "verdict": verdict}))


if __name__ == "__main__":
    main()
