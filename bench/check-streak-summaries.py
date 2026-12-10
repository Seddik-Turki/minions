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


def order_replies(roster, replies):
    if not isinstance(roster, list) or not isinstance(replies, list):
        raise ValueError("Roster and replies must both be JSON arrays")
    slices = {}
    for row in roster:
        if (not isinstance(row, list) or len(row) != 2 or not isinstance(row[0], str)
                or not row[0] or type(row[1]) is not int or row[1] < 0):
            raise ValueError("Each assignment requires [nonempty string ID, nonnegative size]")
        key, size = row
        if key in slices:
            raise ValueError(f"Duplicate assignment ID: {key}")
        slices[key] = [size]
    for row in replies:
        if not isinstance(row, list) or len(row) != 5 or not isinstance(row[0], str):
            raise ValueError("Each reply requires [ID, size, leading, trailing, peak]")
        key, *summary = row
        if key not in slices:
            raise ValueError(f"Unassigned reply ID: {key}")
        assigned = slices[key]
        if len(assigned) != 1:
            raise ValueError(f"Repeated reply ID: {key}")
        if type(summary[0]) is not int or summary[0] != assigned[0]:
            raise ValueError(f"Reply size differs from assignment for {key}")
        slices[key] = summary
    return list(slices.values())


def candidate_retries(rows, threshold):
    """Find missing slices touched by a possible qualifying streak in an unresolved plan."""
    left = {}
    carry = 0
    for i, row in enumerate(rows):
        size = row[0]
        if len(row) == 1:
            left[i] = carry
        trailing = size if len(row) == 1 else row[2]
        carry = carry + size if trailing == size else trailing
    carry = 0
    candidates = []
    for i in reversed(range(len(rows))):
        row = rows[i]
        size = row[0]
        if i in left and size and left[i] + size + carry >= threshold:
            candidates.append(i)
        leading = size if len(row) == 1 else row[1]
        carry = carry + size if leading == size else leading
    return candidates[::-1]


def next_retry(rows, candidates):
    """Minimize the upper bound after a hypothetical all-clear reply, breaking ties by source order."""
    if not candidates:
        return None
    left_peaks = dict.fromkeys(candidates)
    carry = peak = 0
    for i, row in enumerate(rows):
        if i in left_peaks:
            left_peaks[i] = peak
        size, leading, trailing, internal = row if len(row) == 4 else row * 4
        carry, peak = append_slice(carry, peak, size, leading, trailing, internal)
    carry = peak = 0
    best = None
    for i in reversed(range(len(rows))):
        if i in left_peaks:
            # An all-clear nonempty slice separates the prefix from the suffix.
            score = (max(left_peaks[i], peak), i)
            if best is None or score < best:
                best = score
        row = rows[i]
        size, leading, trailing, internal = row if len(row) == 4 else row * 4
        carry, peak = append_slice(carry, peak, size, trailing, leading, internal)
    return best[1]


def retry_outcomes(rows, index, threshold):
    """Test the two extreme genuine replies while every other missing slice stays unknown."""
    trial = list(rows)
    size = trial[index][0]
    trial[index] = [size, 0, 0, 0]
    _, smallest_upper = bounds(trial)
    trial[index] = [size, size, size, size]
    largest_lower, _ = bounds(trial)
    return {"canConfirm": largest_lower >= threshold, "canClear": smallest_upper < threshold}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("slices", type=Path, help="JSON file of ordered slices, or identified replies when using --roster")
    parser.add_argument("--roster", type=Path, help="JSON array of [ID, size] assignments in source order")
    parser.add_argument("--threshold", type=int, required=True)
    parser.add_argument("--retry-ids", action="store_true", help="Include missing assignment IDs that could contribute to the alert")
    parser.add_argument("--next-retry", action="store_true", help="Suggest one candidate to query first when checking whether an alert can be cleared")
    args = parser.parse_args()
    if args.next_retry and args.roster is None:
        parser.error("--next-retry requires --roster")
    if args.retry_ids and args.roster is None:
        parser.error("--retry-ids requires --roster")
    if args.threshold < 1:
        parser.error("--threshold must be positive")
    try:
        rows = json.loads(args.slices.read_text(encoding="utf-8-sig"))
        if args.roster is not None:
            roster = json.loads(args.roster.read_text(encoding="utf-8-sig"))
            rows = order_replies(roster, rows)
        lower, upper = bounds(rows)
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
    verdict = "pass" if lower >= args.threshold else "fail" if upper < args.threshold else "unresolved"
    result = {"lower": lower, "upper": upper, "threshold": args.threshold, "verdict": verdict}
    if args.retry_ids or args.next_retry:
        positions = candidate_retries(rows, args.threshold) if verdict == "unresolved" else []
        if args.retry_ids:
            result["retryIds"] = [roster[i][0] for i in positions]
        if args.next_retry:
            index = next_retry(rows, positions)
            result["nextRetryId"] = roster[index][0] if index is not None else None
            result["nextRetryOutcomes"] = retry_outcomes(rows, index, args.threshold) if index is not None else None
    print(json.dumps(result))


if __name__ == "__main__":
    main()
