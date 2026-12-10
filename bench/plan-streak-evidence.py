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


def plan(rows, threshold, reply_flags=None):
    if not isinstance(rows, list) or type(threshold) is not int or threshold < 1:
        raise ValueError("Expected an ordered JSON array and a positive integer threshold")
    seen = set()
    unknown = []
    prefix = [0]
    intervals = []
    last_false = -1
    confirmed = False
    for i, row in enumerate(rows):
        if not isinstance(row, list) or len(row) != 2:
            raise ValueError(f"Row {i+1} requires [ID, true|false|null]")
        key, flag = row
        if type(key) not in (str, int) or key == "" or key in seen:
            raise ValueError(f"Row {i+1} requires a unique nonempty string or integer ID")
        if flag is not None and type(flag) is not bool:
            raise ValueError(f"Row {i+1} requires true, false or null")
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
    args = parser.parse_args()
    try:
        result = plan(json.loads(args.records.read_text(encoding="utf-8-sig")), args.threshold, read_replies(args.reply))
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result))
