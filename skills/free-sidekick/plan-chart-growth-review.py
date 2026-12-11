"""Choose a minimum set of percentage readings to confirm the observed growth leaders."""
import argparse
import json
from fractions import Fraction
from pathlib import Path

FIELDS = ("start", "end")


def percentage(value):
    return type(value) is int and 0 <= value <= 100


def compare_growth_metrics(values, known, error):
    bounds = {}
    possible_zero = []
    fixed_zero = []
    for name, (start, end) in values.items():
        dx = 0 if 0 in known[name] else error
        dy = 0 if 1 in known[name] else error
        xlo, xhi = max(0, start-dx), min(100, start+dx)
        ylo, yhi = max(0, end-dy), min(100, end+dy)
        if xlo == 0:
            possible_zero.append(name)
            if xhi == 0:
                fixed_zero.append(name)
            continue
        bounds[name] = ((ylo-xhi, Fraction(ylo-xhi, xhi)),
                        (yhi-xlo, Fraction(yhi-xlo, xlo)))
    if fixed_zero:
        return {"status": "undefined", "zeroBaselines": fixed_zero}
    if possible_zero:
        return {"status": "verify_baseline", "checks": [[n, "start"] for n in possible_zero]}

    # Both metrics reach their extrema at the same pair of cell readings.
    floors = [max(low[i] for low, _ in bounds.values()) for i in range(2)]
    possible = [n for n, (_, high) in bounds.items() if all(high[i] >= floors[i] for i in range(2))]
    winner = None
    if len(possible) == 1:
        candidate = possible[0]
        low = bounds[candidate][0]
        if all(low[i] > high[i] for n, (_, high) in bounds.items() if n != candidate for i in range(2)):
            winner = candidate
    return {"status": "confirmed" if winner else "unresolved" if possible else "disjoint",
            "possibleSharedLeaders": possible, "guaranteedWinner": winner}


def plan(rows, error=1, verified=(), *, confirm_ties=False, relative=False, compare_metrics=False, joint_checks=False):
    if not percentage(error):
        raise ValueError("Error bound must be an integer from 0 to 100")
    if not isinstance(rows, list) or len(rows) < 2:
        raise ValueError("Expected at least two [series, start, end] rows")
    values = {}
    for row in rows:
        if (not isinstance(row, list) or len(row) != 3 or not isinstance(row[0], str)
                or not row[0].strip() or not all(map(percentage, row[1:]))):
            raise ValueError("Expected [nonempty series name, integer start %, integer end %]")
        if row[0] in values:
            raise ValueError(f"Repeated series: {row[0]}")
        values[row[0]] = row[1:]
    known = {name: set() for name in values}
    for row in verified:
        if (not isinstance(row, list) or len(row) != 3 or not isinstance(row[0], str)
                or row[0] not in values or row[1] not in FIELDS or not percentage(row[2])):
            raise ValueError("Expected verified [series, start or end, integer %] rows")
        name, field, exact = row
        index = FIELDS.index(field)
        if index in known[name] or abs(exact - values[name][index]) > error:
            raise ValueError(f"Repeated or out-of-bound verification: {name} {field}")
        known[name].add(index)
        values[name][index] = exact

    if joint_checks and (relative or compare_metrics or confirm_ties):
        raise ValueError("Use --joint-checks on its own with --error or --verified")
    if compare_metrics:
        if relative or confirm_ties:
            raise ValueError("--compare-metrics takes the place of --relative and --confirm-ties")
        return compare_growth_metrics(values, known, error)

    metric = {"metric": "relative"} if relative else {}
    if joint_checks:
        metric = {"metric": "both"}
    if relative or joint_checks:
        zeros = [name for name, (start, _) in values.items() if start == 0]
        if zeros:
            fixed = [name for name in zeros if error == 0 or 0 in known[name]]
            return {**metric, "status": "undefined" if fixed else "verify_baseline",
                    "zeroBaselines": zeros, "leaders": [],
                    "checks": [] if fixed else [[name, "start"] for name in zeros]}

    def gain(start, end):
        if joint_checks:
            return end-start, Fraction(end-start, start)
        return Fraction(end-start, start) if relative else end-start

    if joint_checks:
        exact = compare_growth_metrics(values, known, 0)
        if exact["guaranteedWinner"] is None:
            return {**metric, "status": "no_unique_shared_winner",
                    "leaders": exact["possibleSharedLeaders"], "checks": []}
        leaders = [exact["guaranteedWinner"]]
    else:
        gains = {name: gain(start, end) for name, (start, end) in values.items()}
        best = max(gains.values())
        leaders = [name for name, score in gains.items() if score == best]
    tied = len(leaders) > 1
    if tied and not confirm_ties:
        return {**metric, "status": "observed_tie", "leaders": leaders, "checks": []}
    leader = leaders[0]

    def options(name):
        start, end = values[name]
        for mask in range(4):
            cells = [i for i in range(2) if mask & (1 << i)]
            if known[name].intersection(cells):
                continue
            ds, de = (0 if i in known[name] or i in cells else error for i in range(2))
            start_low = max(0, start-ds)
            if (relative or joint_checks) and start_low == 0:
                continue  # Some allowed completion has no defined rate.
            low = gain(min(100, start+ds), max(0, end-de))
            high = gain(start_low, min(100, end+de))
            yield low, high, [[name, FIELDS[i]] for i in cells]

    plans = []
    for floor, ceiling, winner_checks in options(leader):
        if tied and floor != ceiling:
            continue
        checks = winner_checks.copy()
        for name in values:
            if name == leader:
                continue
            if tied and name in leaders:
                feasible = [extra for low, high, extra in options(name) if low == high == floor]
            elif joint_checks:
                feasible = [extra for _, high, extra in options(name)
                            if high[0] < floor[0] and high[1] < floor[1]]
            else:
                feasible = [extra for _, high, extra in options(name) if high < floor]
            if not feasible:
                break
            checks.extend(min(feasible, key=len))
        else:
            plans.append(checks)
    checks = min(plans, key=len)
    return {**metric, "status": "review" if checks else "confirmed", "leaders": leaders, "checks": checks}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rows", type=Path, help="JSON array of [series, start %, end %]")
    parser.add_argument("--error", type=int, default=1, help="maximum absolute error per unverified cell")
    parser.add_argument("--verified", type=Path, help="JSON array of [series, start or end, exact %]")
    parser.add_argument("--confirm-ties", action="store_true", help="plan checks for every observed co-leader")
    parser.add_argument("--relative", action="store_true", help="rank by (end minus start) / start")
    parser.add_argument("--compare-metrics", action="store_true", help="check for a shared percentage-point and relative growth winner")
    parser.add_argument("--joint-checks", action="store_true", help="plan minimum checks for a unique winner under both metrics")
    args = parser.parse_args()
    try:
        verified = json.loads(args.verified.read_text(encoding="utf-8-sig")) if args.verified else []
        if not isinstance(verified, list):
            raise ValueError("Expected an array of verified readings")
        result = plan(json.loads(args.rows.read_text(encoding="utf-8-sig")), args.error, verified, confirm_ties=args.confirm_ties, relative=args.relative, compare_metrics=args.compare_metrics, joint_checks=args.joint_checks)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result))
