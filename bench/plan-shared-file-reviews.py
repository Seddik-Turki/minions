"""Assign reports to workers that can reuse files within a fixed snapshot."""
import argparse
import json
from pathlib import Path


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Repeated JSON field: {key}")
        result[key] = value
    return result


def plan(spec, workers, *, balance_bytes=False):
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

    return {"workerCount": workers, "totalBytes": sum(loads), "peakBytes": max(loads, default=0),
            "assignments": [{"worker": i + 1, "reports": names, "bytes": loads[i]}
                            for i, names in enumerate(assigned)]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--workers", required=True, type=int)
    parser.add_argument("--balance-bytes", action="store_true",
                        help="prefer the lowest projected worker byte load when assigning each report")
    args = parser.parse_args()
    try:
        with args.manifest.open(encoding="utf-8-sig") as source:
            spec = json.load(source, object_pairs_hook=unique_fields)
        print(json.dumps(plan(spec, args.workers, balance_bytes=args.balance_bytes), separators=(",", ":")))
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
