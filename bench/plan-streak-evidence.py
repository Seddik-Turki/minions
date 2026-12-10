"""Find unknown records that can affect a consecutive-true threshold."""
import argparse
import json
from pathlib import Path


def read_replies(paths):
    flags = {}
    for path in paths:
        reply = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(reply, list):
            raise ValueError(f"{path}: expected an array of [ID, boolean] pairs")
        for index, row in enumerate(reply, 1):
            if not isinstance(row, list) or len(row) != 2:
                raise ValueError(f"{path}: reply row {index} requires [ID, boolean]")
            key, flag = row
            if type(key) not in (str, int) or key == "" or type(flag) is not bool:
                raise ValueError(f"{path}: invalid ID or boolean at reply row {index}")
            if key in flags and flags[key] != flag:
                raise ValueError(f"{path}: conflicting replies for {key!r}")
            flags[key] = flag
    return flags


def plan(rows, threshold, reply_flags=None, *, last_source_digits=None, include_witness=False,
         include_streak_bounds=False):
    if not isinstance(rows, list) or type(threshold) is not int or threshold < 1:
        raise ValueError("Expected an ordered JSON array and a positive integer threshold")
    if last_source_digits is not None:
        if (not isinstance(last_source_digits, str) or len(last_source_digits) != len(rows)
                or any(digit not in "01" for digit in last_source_digits)):
            raise ValueError("Expected one binary digit per roster row in a JSON string")
    seen = set()
    unknown = []
    prefix = [0]
    intervals = []
    last_false = -1
    confirmed = False
    longest_known = longest_possible = 0
    true_run = 0
    first_pass_end = None
    fail_positions = []
    for i, row in enumerate(rows):
        if not isinstance(row, list) or len(row) != 2:
            raise ValueError(f"Row {i+1} requires [ID, true|false|null]")
        key, flag = row
        if type(key) not in (str, int) or key == "" or key in seen:
            raise ValueError(f"Row {i+1} requires a unique nonempty string or integer ID")
        if flag is not None and type(flag) is not bool:
            raise ValueError(f"Row {i+1} requires true, false or null")
        if last_source_digits is not None:
            contributed = last_source_digits[i] == "1"
            if flag is False and contributed:
                raise ValueError(f"Last source conflicts with known false flag for {key!r}")
            if flag is None:
                flag = contributed
        if reply_flags and key in reply_flags:
            if flag is not None and flag != reply_flags[key]:
                raise ValueError(f"Reply conflicts with known flag for {key!r}")
            flag = reply_flags[key]
        seen.add(key)
        if flag is None:
            unknown.append(key)
        elif not flag:
            last_false = i
        prefix.append(len(unknown))
        start = i + 1 - threshold
        if include_witness or include_streak_bounds:
            true_run = true_run + 1 if flag is True else 0
        if include_streak_bounds:
            longest_known = max(longest_known, true_run)
            longest_possible = max(longest_possible, i - last_false)
        if include_witness:
            if true_run == threshold and first_pass_end is None:
                first_pass_end = i + 1
            # Hit the earliest uncovered window at its rightmost known false.
            if start >= 0 and last_false >= start and (not fail_positions or fail_positions[-1] < start):
                fail_positions.append(last_false)
        if start <= last_false:
            continue
        # Half-open interval of unknown IDs in this feasible window.
        lo, hi = prefix[start], len(unknown)
        if lo == hi:
            confirmed = True
            continue
        # Both endpoints advance monotonically. Keep only inclusion-minimal windows.
        if intervals and intervals[-1][0] == lo:
            continue
        if intervals and intervals[-1][1] == hi:
            intervals.pop()
        intervals.append((lo, hi))

    if reply_flags:
        for key in reply_flags:
            if key not in seen:
                raise ValueError(f"Unknown reply ID {key!r}")
    verdict = "pass" if confirmed else "unresolved" if intervals else "fail"
    result = {"verdict": verdict, "pivotalIds": [], "confirmIds": [], "clearIds": []}
    if include_streak_bounds:
        result["longestStreak"] = {"minimum": longest_known, "maximum": longest_possible}
    if include_witness:
        if verdict == "pass":
            result["witnessIds"] = [key for key, _ in rows[first_pass_end-threshold:first_pass_end]]
        elif verdict == "fail":
            result["witnessIds"] = [rows[i][0] for i in fail_positions]
        else:
            result["witnessIds"] = None
    if verdict != "unresolved":
        return result
    lo, hi = min(intervals, key=lambda span: span[1] - span[0])
    result["confirmIds"] = unknown[lo:hi]
    end = 0
    last_hit = -1
    for lo, hi in intervals:
        result["pivotalIds"].extend(unknown[max(lo, end):hi])
        end = hi
        if last_hit < lo:
            last_hit = hi - 1
            result["clearIds"].append(unknown[last_hit])
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("records", type=Path)
    parser.add_argument("--threshold", type=int, required=True)
    parser.add_argument("--reply", type=Path, action="append", default=[],
                        help="apply a partial JSON array of [ID, boolean] pairs (repeatable)")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--last-source-digits", type=Path, metavar="FILE",
                        help="resolve unknown OR flags using the final source's JSON string of 0/1 in roster order")
    source.add_argument("--last-source-mask", type=Path, metavar="FILE",
                        help="resolve the final source from a nonnegative JSON integer, first row at bit 0")
    parser.add_argument("--expect-assignment", metavar="ID",
                        help="require a final-source reply of [assignment ID, payload] matching this ID")
    parser.add_argument("--include-witness", action="store_true",
                        help="include a smallest set of known day IDs proving the verdict (null if unresolved)")
    parser.add_argument("--include-streak-bounds", action="store_true",
                        help="report the minimum and maximum possible longest run after applying replies")
    args = parser.parse_args()
    reply_path = args.last_source_digits or args.last_source_mask
    if args.expect_assignment is not None:
        if reply_path is None:
            parser.error("--expect-assignment requires --last-source-digits or --last-source-mask")
        if not args.expect_assignment.strip():
            parser.error("--expect-assignment requires a nonblank ID")
    try:
        rows = json.loads(args.records.read_text(encoding="utf-8-sig"))
        digits = None
        if reply_path is not None:
            payload = json.loads(reply_path.read_text(encoding="utf-8-sig"))
            if args.expect_assignment is not None:
                if not isinstance(payload, list) or len(payload) != 2:
                    raise ValueError("Expected [assignment ID, payload] from the last source")
                assignment, payload = payload
                if assignment != args.expect_assignment:
                    raise ValueError(f"Reply assignment differs from expected {args.expect_assignment!r}")
            if args.last_source_mask is not None:
                if not isinstance(rows, list):
                    raise ValueError("Expected an ordered JSON array of records")
                if type(payload) is not int or payload < 0:
                    raise ValueError("Expected a nonnegative JSON integer from the last source")
                if payload.bit_length() > len(rows):
                    raise ValueError("Last-source mask sets a bit outside the roster")
                bits = format(payload, "b")[::-1] if payload else ""
                digits = bits.ljust(len(rows), "0")
            elif isinstance(payload, str):
                digits = payload
            else:
                raise ValueError("Expected a JSON string of binary digits from the last source")
        result = plan(rows, args.threshold, read_replies(args.reply), last_source_digits=digits,
                      include_witness=args.include_witness, include_streak_bounds=args.include_streak_bounds)
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result))
