"""Assign reports to workers that can reuse files within a fixed snapshot."""
import argparse
from bisect import bisect_left
from collections import Counter
from itertools import accumulate
import json
from pathlib import Path


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Repeated JSON field: {key}")
        result[key] = value
    return result


def lower_bounds(dependencies, sizes, capacities):
    if not capacities:
        return {"totalBytes": 0, "peakBytes": 0}
    # Capacities are largest first. The first k must hold all reports using
    # a file before k copies can possibly suffice.
    room = list(accumulate(capacities))
    uses = Counter(path for paths in dependencies.values() for path in paths)
    copies = {path: 1 + bisect_left(room, count) for path, count in uses.items()}
    total = sum(sizes[path] * count for path, count in copies.items())
    active = len(capacities)
    mandatory = {path for path, count in copies.items() if count == active}
    common_bytes = sum(sizes[path] for path in mandatory)
    largest_extra = max(sum(sizes[path] for path in paths - mandatory)
                        for paths in dependencies.values())
    return {"totalBytes": total, "peakBytes": max((total + active - 1) // active,
                                                  common_bytes + largest_extra)}


def plan(spec, workers, *, balance_bytes=False, include_bounds=False):
    if workers < 1:
        raise ValueError("Worker count must be positive")
    if not isinstance(spec, dict) or set(spec) != {"sizes", "reports"}:
        raise ValueError("Expected sizes and reports objects")
    sizes, reports = spec["sizes"], spec["reports"]
    if not isinstance(sizes, dict) or not isinstance(reports, dict):
        raise ValueError("Expected sizes and reports objects")
    if any(type(n) is not int or n < 0 for n in sizes.values()):
        raise ValueError("File sizes must be nonnegative integers")

    dependencies = {}
    for name, items in reports.items():
        if not isinstance(items, list) or not all(isinstance(path, str) for path in items):
            raise ValueError(f"Expected a file list for report {name!r}")
        paths = set(items)
        unknown = paths.difference(sizes)
        if unknown:
            raise ValueError(f"Unknown file in {name!r}: {min(unknown)!r}")
        dependencies[name] = paths

    def weight(paths):
        return sum(sizes[path] for path in paths)

    base, extra = divmod(len(reports), workers)
    caps = [base + (i < extra) for i in range(min(len(reports), workers))]
    assigned = [[] for _ in caps]
    cached = [set() for _ in caps]
    loads = [0] * len(caps)
    for name in sorted(reports, key=lambda key: (-weight(dependencies[key]), key)):
        paths = dependencies[name]
        choices = []
        for i, cap in enumerate(caps):
            if len(assigned[i]) < cap:
                cost = weight(paths - cached[i])
                projected = loads[i] + cost
                priority = (projected, cost) if balance_bytes else (cost, projected)
                choices.append((priority, i, cost))
        _, worker, added = min(choices)
        assigned[worker].append(name)
        cached[worker].update(paths)
        loads[worker] += added

    result = {"workerCount": workers, "totalBytes": sum(loads), "peakBytes": max(loads, default=0),
            "assignments": [{"worker": i + 1, "reports": names, "bytes": loads[i]}
                            for i, names in enumerate(assigned)]}
    if include_bounds:
        result["lowerBounds"] = lower_bounds(dependencies, sizes, caps)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--workers", required=True, type=int)
    parser.add_argument("--balance-bytes", action="store_true",
                        help="prefer the lowest projected worker byte load when assigning each report")
    parser.add_argument("--include-bounds", action="store_true", help="include total and peak byte lower bounds")
    args = parser.parse_args()
    try:
        with args.manifest.open(encoding="utf-8-sig") as source:
            spec = json.load(source, object_pairs_hook=unique_fields)
        result = plan(spec, args.workers, balance_bytes=args.balance_bytes, include_bounds=args.include_bounds)
        print(json.dumps(result, separators=(",", ":")))
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
