"""Check monthly worker totals against trusted consecutive seven-day sums."""
import argparse
import calendar
import json
import sys
from itertools import accumulate, combinations
from pathlib import Path


def counts(value, length, name):
    if not isinstance(value, list) or len(value) != length:
        raise ValueError(f"{name} requires {length} counts")
    if any(type(n) is not int or n < 0 for n in value):
        raise ValueError(f"{name} requires nonnegative integers")
    return value


def diagnose(report):
    if not isinstance(report, dict) or set(report) - {"year", "weekly", "monthly", "check", "annual"}:
        raise ValueError("Expected year, weekly, monthly and optional check or annual totals")
    year = report.get("year")
    if type(year) is not int or not 1 <= year <= 9999:
        raise ValueError("Expected a calendar year between 1 and 9999")
    bounds = [0, *accumulate(calendar.monthrange(year, m)[1] for m in range(1, 13))]
    weekly = counts(report.get("weekly"), bounds[-1] - 6, "weekly")
    totals = counts(report.get("monthly"), 12, "monthly").copy()
    monthly_sum = sum(totals)
    annual = None
    if "annual" in report:
        annual = counts([report["annual"]], 1, "annual")[0]
    spans = list(zip(bounds, bounds[1:]))
    labels = [f"{year:04}-{m:02}" for m in range(1, 13)]
    if "check" in report:
        totals.extend(counts([report["check"]], 1, "check"))
        spans.append((1, 5) if calendar.isleap(year) else (2, 4))
        labels.append("check")

    offsets = [0] * bounds[-1]
    for i in range(7, len(offsets)):
        offsets[i] = offsets[i-7] + weekly[i-6] - weekly[i-7]
    floors = [-min(offsets[r::7]) for r in range(7)]
    edges = []
    for (a, b), total in zip(spans, totals):
        base = sum(offsets[a:b]) + (b//7 - a//7) * weekly[0]
        edges.append((a % 7, b % 7, total - base))

    repairs = []
    for suspect, (start, end, observed) in enumerate(edges):
        # The calendar graph stays connected after dropping any one report.
        adjacent = [[] for _ in range(7)]
        for i, (a, b, weight) in enumerate(edges):
            if i != suspect:
                adjacent[a].append((b, weight))
                adjacent[b].append((a, -weight))
        prefix = {0: 0}
        todo = [0]
        while todo:
            a = todo.pop()
            for b, weight in adjacent[a]:
                if b not in prefix:
                    prefix[b] = prefix[a] + weight
                    todo.append(b)
        if any(prefix[b] - prefix[a] != weight for i, (a, b, weight) in enumerate(edges)
               if i != suspect):
            continue
        prefix[7] = weekly[0]
        if any(prefix[r+1] - prefix[r] < floors[r] for r in range(7)):
            continue
        delta = prefix[end] - prefix[start] - observed
        # A repair to the January check leaves all twelve monthly totals intact.
        if annual is not None and monthly_sum + (delta if suspect < 12 else 0) != annual:
            continue
        if delta == 0:
            return {"status": "consistent", "repairs": []}
        repairs.append({"report": labels[suspect], "observed": totals[suspect],
                        "corrected": totals[suspect] + delta})
    status = "inconsistent" if not repairs else "unique" if len(repairs) == 1 else "ambiguous"
    return {"status": status, "repairs": repairs}


def diagnose_swaps(report):
    if diagnose(report)["status"] == "consistent":
        return {"status": "consistent", "swaps": []}
    observed = report["monthly"]
    swaps = []
    for a, b in combinations(range(12), 2):
        if observed[a] == observed[b]:
            continue
        trial = observed.copy()
        trial[a], trial[b] = trial[b], trial[a]
        if diagnose({**report, "monthly": trial})["status"] == "consistent":
            swaps.append([a+1, b+1])
    status = "inconsistent" if not swaps else "unique" if len(swaps) == 1 else "ambiguous"
    return {"status": status, "swaps": swaps}


def diagnose_weighted_swap(report):
    if not isinstance(report, dict) or set(report) != {"monthly", "weighted"}:
        raise ValueError("Expected monthly and weighted totals")
    observed = counts(report["monthly"], 12, "monthly")
    trusted = counts(report["weighted"], 3, "weighted")

    def weighted(values):
        return [sum(m**power * n for m, n in enumerate(values, 1)) for power in (1, 2, 3)]

    if weighted(observed) == trusted:
        return {"status": "consistent", "swaps": []}
    for a, b in combinations(range(12), 2):
        trial = observed.copy()
        trial[a], trial[b] = trial[b], trial[a]
        if weighted(trial) == trusted:
            # Three exact moments uniquely identify a single unequal pair.
            return {"status": "unique", "swaps": [[a+1, b+1]]}
    return {"status": "inconsistent", "swaps": []}


def unique_fields(pairs):
    result = {}
    for name, value in pairs:
        if name in result:
            raise ValueError(f"Repeated report field: {name}")
        result[name] = value
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    modes = parser.add_mutually_exclusive_group()
    parser.set_defaults(check=diagnose)
    modes.add_argument("--weighted-swap", dest="check", action="store_const", const=diagnose_weighted_swap,
                       help="check twelve monthly counts against three trusted month-weighted totals")
    modes.add_argument("--month-swap", dest="check", action="store_const", const=diagnose_swaps,
                        help="try exchanging two monthly labels when the observed counts are inconsistent")
    args = parser.parse_args()
    try:
        report = json.loads(args.report.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_fields)
    except RecursionError:
        parser.exit(1, "Report JSON is nested too deeply\n")
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    try:
        result = args.check(report)
    except ValueError as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, separators=(",", ":")))
    return 0 if result["status"] in {"consistent", "unique"} else 3


if __name__ == "__main__":
    sys.exit(main())
