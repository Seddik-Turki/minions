"""Find tool-capable providers with the lowest listed base price for a model."""
import argparse
import hashlib
import json
from decimal import Decimal
from fractions import Fraction
from pathlib import Path


def offers(catalog, key):
    result = {}
    if not isinstance(catalog, dict) or not catalog:
        raise ValueError("Expected a nonempty provider catalog")
    for provider, entry in catalog.items():
        if not isinstance(entry, dict) or not isinstance(entry.get("models"), dict):
            raise ValueError(f"Missing model listings for {provider}")
        if key not in entry["models"]:
            continue
        model = entry["models"][key]
        if not isinstance(model, dict):
            raise ValueError(f"Invalid model listing for {provider}/{key}")
        cost = model.get("cost")
        if model.get("tool_call") is not True or not isinstance(cost, dict):
            continue
        pair = [cost.get(field) for field in ("input", "output")]
        if all(isinstance(p, Decimal) and p.is_finite() and p >= 0 for p in pair):
            result[provider] = tuple(pair)
    return result


def winning_intervals(rates, low, high):
    selected = {}
    for provider, (i, o) in rates.items():
        left, right = low, high
        for other_i, other_o in rates.values():
            delta = i - other_i
            gap = other_o - o
            if delta > 0:
                right = min(right, gap / delta)
            elif delta < 0:
                left = max(left, gap / delta)
            elif gap < 0:
                break
            if left > right:
                break
        else:
            selected[provider] = (left, right)
    return selected


def cheapest(rates, low, high):
    return set(winning_intervals(rates, low, high))


def interval_rows(intervals):
    return [[p, *map(str, intervals[p])] for p in sorted(intervals)]


def ratio(value):
    try:
        return Fraction(value)
    except (ValueError, ZeroDivisionError) as error:
        raise argparse.ArgumentTypeError("expected a finite token ratio") from error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    parser.add_argument("model", help="exact, case-sensitive catalog model key")
    parser.add_argument("--input-per-output", nargs=2, type=ratio, default=(1, 10),
                        metavar=("LOW", "HIGH"), help="inclusive input/output token ratios (default: 1 10)")
    parser.add_argument("--provider", action="append", metavar="ID",
                        help="restrict comparison to this exact catalog provider ID (repeatable)")
    parser.add_argument("--single-provider-outage", action="store_true",
                        help="also retain every cheapest offer after one provider ID disappears")
    parser.add_argument("--show-winning-ratios", action="store_true",
                        help="show inclusive ratio bounds for each cheapest provider")
    parser.add_argument("--expected-sha256", help="verify the source snapshot before reading offers")
    args = parser.parse_args()
    low, high = args.input_per_output
    if not 0 <= low <= high:
        parser.error("expected 0 <= LOW <= HIGH")
    try:
        raw = args.catalog.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        if args.expected_sha256 is not None and args.expected_sha256.lower() != digest:
            raise ValueError("Catalog SHA-256 differs from the expected digest")
        catalog = json.loads(raw, parse_int=Decimal, parse_float=Decimal)
        prices = offers(catalog, args.model)
        scope = {}
        if args.provider:
            providers = set(args.provider)
            missing = sorted(providers.difference(catalog))
            if missing:
                raise ValueError("Unknown catalog provider IDs: " + ", ".join(missing))
            prices = {p: pair for p, pair in prices.items() if p in providers}
            scope["providers"] = sorted(providers)
        rates = {p: tuple(map(Fraction, pair)) for p, pair in prices.items()}
        normal = winning_intervals(rates, low, high)
        keep = set(normal)
        details = {}
        if args.show_winning_ratios:
            details["winningRatios"] = interval_rows(normal)
        if args.single_provider_outage:
            if args.show_winning_ratios:
                details["winningRatiosAfterLoss"] = {}
            for lost in sorted(normal):
                remaining = {p: v for p, v in rates.items() if p != lost}
                fallback = winning_intervals(remaining, low, high)
                keep.update(fallback)
                if args.show_winning_ratios:
                    details["winningRatiosAfterLoss"][lost] = interval_rows(fallback)
        print(json.dumps({"catalogSha256": digest, "model": args.model, **scope,
                          "inputPerOutput": [str(low), str(high)],
                          "singleProviderOutage": args.single_provider_outage, "pricedOffers": len(prices),
                          "offers": [[p, *map(str, prices[p])] for p in sorted(keep)], **details}, separators=(",", ":")))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
