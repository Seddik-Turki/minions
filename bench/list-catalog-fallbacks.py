"""List advertised OpenRouter fallback providers from a saved Minions catalog."""
import argparse
import json
from itertools import combinations, product
from pathlib import Path


def string_list(row, key):
    items = row.get(key)
    if not isinstance(items, list) or not all(isinstance(s, str) and s.strip() for s in items):
        raise ValueError(f"Expected a list of names in {key}")
    return items


def fallbacks(catalog, required, offline):
    rows = catalog.get("openRouterFreeEndpoints") if isinstance(catalog, dict) else None
    if not isinstance(rows, list):
        raise ValueError("Expected openRouterFreeEndpoints array")
    seen = set()
    known = set()
    matches = []
    for row in rows:
        model = row.get("model") if isinstance(row, dict) else None
        if not isinstance(model, str) or not model.strip() or model in seen:
            raise ValueError(f"Missing or repeated model ID: {model!r}")
        seen.add(model)
        providers = string_list(row, "providers")
        known.update(providers)
        modalities = string_list(row, "inputModalities")
        remaining = sorted(set(providers) - offline)
        if remaining and required.issubset(modalities):
            matches.append({"model": model, "providers": remaining})
    unknown = offline - known
    if unknown:
        raise ValueError(f"Unknown offline provider: {', '.join(sorted(unknown))}")
    return matches


def reviewer_pairs(matches):
    pairs = []
    for first, second in combinations(matches, 2):
        for left, right in product(first["providers"], second["providers"]):
            if left != right:
                pairs.append([{"model": first["model"], "provider": left},
                              {"model": second["model"], "provider": right}])
    return pairs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    parser.add_argument("--requires", action="append", default=[], metavar="MODALITY",
                        help="require this advertised input modality (repeat for all required inputs)")
    parser.add_argument("--offline", action="append", default=[], metavar="PROVIDER",
                        help="exclude this exact provider name (repeat for multiple outages)")
    parser.add_argument("--reviewer-pairs", action="store_true",
                        help="list unordered pairs of distinct model IDs on distinct named providers")
    args = parser.parse_args()
    try:
        catalog = json.loads(args.catalog.read_text(encoding="utf-8-sig"))
        matches = fallbacks(catalog, set(args.requires), set(args.offline))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(reviewer_pairs(matches) if args.reviewer_pairs else matches))


if __name__ == "__main__":
    main()
