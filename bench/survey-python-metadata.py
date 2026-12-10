from collections import Counter
from importlib.metadata import distributions
from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.utils import canonicalize_name
import json

def summarize():
    totals = Counter()
    targets = {v: Counter(admits=0, excludes=0, missing=0, invalid=0) for v in ("3.10.0", "3.11.0", "3.12.0", "3.13.0", "3.14.0")}
    seen = set()
    for dist in distributions():
        name = dist.metadata.get("Name")
        if not name:
            totals["unnamed"] += 1
            continue
        identity = (canonicalize_name(name), dist.version)
        if identity in seen:
            totals["duplicate_records"] += 1
            continue
        seen.add(identity)
        value = dist.metadata.get("Requires-Python")
        try:
            spec = SpecifierSet(value) if value and value.strip() else None
            unknown = "missing"
        except InvalidSpecifier:
            spec, unknown = None, "invalid"
        for version, counts in targets.items():
            status = unknown if spec is None else ("admits" if spec.contains(version) else "excludes")
            counts[status] += 1
    return {"installedNameVersionPairs": len(seen), "omittedRecords": dict(totals),
            "targets": {v: dict(c) for v, c in targets.items()}}

if __name__ == "__main__":
    print(json.dumps(summarize(), indent=2))
