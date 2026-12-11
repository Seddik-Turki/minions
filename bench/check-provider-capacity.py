"""List upstreams that can serve one task according to a saved Minions catalog."""
import argparse
from collections import Counter
from hashlib import sha256
from itertools import combinations
import json
from pathlib import Path
import re


def check(catalog, modality, prompt, completion, offline, show_missing=False):
    if min(prompt, completion) < 0:
        raise ValueError("Token requirements must be nonnegative")
    required_inputs = {modality} if isinstance(modality, str) else set(modality)
    models = catalog.get("openRouterFreeEndpoints") if isinstance(catalog, dict) else None
    if not isinstance(models, list):
        raise ValueError("Expected openRouterFreeEndpoints array")
    seen = set()
    reported = set()
    for model in models:
        name = model.get("model") if isinstance(model, dict) else None
        if not isinstance(name, str) or not name.strip() or name in seen:
            raise ValueError(f"Missing or repeated model ID: {name!r}")
        seen.add(name)
        for field in ("providers", "inputModalities"):
            names = model.get(field)
            if not isinstance(names, list) or not all(isinstance(s, str) and s.strip() for s in names):
                raise ValueError(f"Expected a list of names in {field} for {name}")
        reported.update(model["providers"])
    unknown = offline - reported
    if unknown:
        raise ValueError("Unknown offline provider: " + ", ".join(sorted(unknown)))
    result = {}
    needs = (("contextLength", prompt + completion), ("maxPromptTokens", prompt),
             ("maxCompletionTokens", completion))
    for model in models:
        name = model["model"]
        if not required_inputs.issubset(model["inputModalities"]):
            continue
        active = set(model["providers"]) - offline
        observed, possible, documented = set(), set(), set()
        checks = []
        for index, endpoint in enumerate(model.get("endpointLimits", [])):
            host = endpoint["provider"]
            if host not in model["providers"]:
                raise ValueError(f"Unlisted provider {host} for {name}")
            if host not in active:
                continue
            observed.add(host)
            limits = [endpoint.get(field) for field, required in needs]
            if any(n is not None and (type(n) is not int or n < 0) for n in limits):
                raise ValueError(f"Invalid endpoint limit for {name} on {host}")
            if any(n is not None and n < required for n, (_, required) in zip(limits, needs)):
                continue
            possible.add(host)
            if None not in limits:
                documented.add(host)
            elif show_missing:
                checks.append({"provider": host, "endpointIndex": index,
                               "required": {field: need for field, need in needs if endpoint.get(field) is None}})
        result[name] = {"documented": sorted(documented),
                        "possible": sorted(possible | (active - observed))}
        if show_missing:
            checks.extend({"provider": host, "endpointIndex": None, "required": dict(needs)}
                          for host in sorted(active - observed))
            result[name]["missingLimits"] = [row for row in checks if row["provider"] not in documented]
    return result


def reviewer_pairs(report, list_all=False):
    """Count unordered route pairs with different model IDs and upstream labels."""
    result = {}
    for tier in ("documented", "possible"):
        routes = sorted((model, host) for model, limits in report.items() for host in limits[tier])
        by_model = Counter(model for model, _ in routes)
        by_host = Counter(host for _, host in routes)
        # Each route occurs once and lies in both its model and provider groups.
        partners = [len(routes) - by_model[model] - by_host[host] + 1 for model, host in routes]
        count = sum(partners) // 2
        example = None
        if count:
            left = next(route for route, n in zip(routes, partners) if n)
            right = next(route for route in routes if route[0] != left[0] and route[1] != left[1])
            example = [{"model": model, "provider": host} for model, host in (left, right)]
        result[tier] = {"pairCount": count, "example": example}
        if list_all:
            result[tier]["pairs"] = [
                [{"model": model, "provider": host} for model, host in (left, right)]
                for left, right in combinations(routes, 2)
                if left[0] != right[0] and left[1] != right[1]
            ]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    parser.add_argument("--expect-catalog-sha256", metavar="HEX",
                        help="require this SHA-256 digest of the raw catalog file")
    parser.add_argument("--input-modality", required=True, action="append", metavar="TYPE",
                        help="required model input type; repeat for each type in the same task")
    parser.add_argument("--prompt-tokens", type=int, required=True)
    parser.add_argument("--completion-tokens", type=int, required=True)
    parser.add_argument("--offline", action="append", default=[], metavar="PROVIDER")
    pair_mode = parser.add_mutually_exclusive_group()
    pair_mode.add_argument("--show-missing-limits", action="store_true",
                          help="list the minimum values to verify on each possible but undocumented endpoint")
    pair_mode.add_argument("--reviewer-pairs", action="store_true",
                        help="count pairs of distinct model IDs on distinct upstream providers and show one example")
    pair_mode.add_argument("--list-reviewer-pairs", action="store_true",
                          help="include every eligible pair in each capacity category")
    args = parser.parse_args()
    try:
        raw = args.catalog.read_bytes()
        if args.expect_catalog_sha256 is not None:
            if not re.fullmatch(r"[0-9a-fA-F]{64}", args.expect_catalog_sha256):
                raise ValueError("Expected a 64-digit catalog SHA-256")
            if sha256(raw).hexdigest() != args.expect_catalog_sha256.lower():
                raise ValueError("Catalog SHA-256 differs")
        data = json.loads(raw.decode("utf-8-sig"))
        report = check(data, args.input_modality, args.prompt_tokens, args.completion_tokens,
                       set(args.offline), show_missing=args.show_missing_limits)
        if args.reviewer_pairs or args.list_reviewer_pairs:
            report = reviewer_pairs(report, list_all=args.list_reviewer_pairs)
    except (KeyError, TypeError, ValueError, OSError) as exc:
        parser.error(str(exc))
    print(json.dumps(report, indent=2, sort_keys=True))
