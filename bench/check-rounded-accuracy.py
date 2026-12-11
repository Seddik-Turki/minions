"""Bound pooled accuracy from disjoint shard reports with known display precision."""
import argparse
import json
import re
from itertools import chain


ROUNDING_RULES = ("half-up", "half-even", "either", "truncate")


def percent(text):
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", text):
        raise ValueError(f"Expected a percentage from 0 to 100: {text!r}")
    whole, _, decimals = text.partition(".")
    value, scale = int(whole + decimals), 100 * 10 ** len(decimals)
    if value > scale:
        raise ValueError(f"Percentage exceeds 100: {text!r}")
    return value, scale


def display_bounds(n, display, rule):
    value, scale = display
    if rule == "truncate":
        return (value * n + scale - 1) // scale, min(n, ((value + 1) * n - 1) // scale)
    divisor = 2 * scale
    odd_display = value % 2 == 1
    lower_open = rule == "half-even" and odd_display
    upper_open = rule == "half-up" or odd_display
    return (max(0, ((2 * value - 1) * n + lower_open + divisor - 1) // divisor),
            min(n, ((2 * value + 1) * n - upper_open) // divisor))


def minimum_corrections(gains, needed):
    chosen = []
    # Each exact correction independently tightens the same pooled bound.
    for name in sorted(gains, key=lambda key: (-gains[key], key)):
        if needed <= 0:
            break
        chosen.append(name)
        needed -= gains[name]
    return chosen


def summarize(shards, threshold, rounding="half-up", exact_counts=(), missing_shards=(), exact_shards=(), answer_at_least=None, suggest_next=False, show_minimum=False, *, shard_rounding=(), complements=()):
    if rounding not in ROUNDING_RULES:
        raise ValueError(f"Unknown rounding rule: {rounding!r}")
    overrides = {}
    for name, rule in shard_rounding:
        if name in overrides or rule not in ROUNDING_RULES:
            raise ValueError(f"Expected one valid rounding rule for {name!r}, got {rule!r}")
        overrides[name] = rule
    opposite = {}
    for name, shown in complements:
        if name in opposite:
            raise ValueError(f"Repeated complement for {name!r}")
        opposite[name] = percent(shown)
    target, target_scale = percent(threshold)
    reports = {}
    total = lower = upper = 0
    def shard_size(name, denominator):
        if not name.strip() or name in reports:
            raise ValueError(f"Expected a distinct nonblank shard ID: {name!r}")
        if not re.fullmatch(r"[0-9]+", denominator) or int(denominator) == 0:
            raise ValueError(f"{name}: expected a positive observation count")
        return int(denominator)

    for name, shown, denominator in shards:
        n = shard_size(name, denominator)
        display = percent(shown)
        rule = overrides.pop(name, rounding)
        first, last = display_bounds(n, display, rule)
        if first > last:
            raise ValueError(f"{name}: no integer correct count gives {shown}% of {n}")
        if name in opposite:
            complement = opposite.pop(name)
            compatible = []
            for convention in (("half-up", "half-even") if rule == "either" else (rule,)):
                lo, hi = display_bounds(n, display, convention)
                other_lo, other_hi = display_bounds(n, complement, convention)
                lo, hi = max(lo, n - other_hi), min(hi, n - other_lo)
                if lo <= hi:
                    compatible.append((lo, hi))
            if not compatible:
                raise ValueError(f"{name}: no count satisfies both displayed percentages")
            first, last = min(lo for lo, hi in compatible), max(hi for lo, hi in compatible)
        reports[name] = {"observations": n, "minCorrect": first, "maxCorrect": last}
        total += n
        lower += first
        upper += last

    if opposite:
        raise ValueError(f"Complement requires a rounded shard: {sorted(opposite)!r}")
    if overrides:
        raise ValueError(f"Rounding override requires a rounded shard: {sorted(overrides)!r}")

    # Register each exact report's denominator, then apply its count through the
    # same validation used for a worker that returns after its assignment.
    exact_shards = tuple(exact_shards)
    exact_sizes = ((name, n) for name, count, n in exact_shards)
    for name, denominator in chain(missing_shards, exact_sizes):
        n = shard_size(name, denominator)
        reports[name] = {"observations": n, "minCorrect": 0, "maxCorrect": n}
        total += n
        upper += n

    seen = set()
    corrections = {}
    fixed_names = {name for name, _, _ in exact_shards} if show_minimum else set()
    initial_counts = ((name, count) for name, count, n in exact_shards)
    for name, count in chain(initial_counts, exact_counts):
        if name not in reports or name in seen:
            raise ValueError(f"Expected one exact count per known shard: {name!r}")
        seen.add(name)
        row = reports[name]
        if not re.fullmatch(r"[0-9]+", count):
            raise ValueError(f"{name}: expected a nonnegative integer correct count")
        k = int(count)
        if not row["minCorrect"] <= k <= row["maxCorrect"]:
            raise ValueError(f"{name}: {k} conflicts with the shard bounds "
                             f"({row['minCorrect']} to {row['maxCorrect']} possible)")
        if show_minimum and name not in fixed_names:
            corrections[name] = (k - row["minCorrect"], row["maxCorrect"] - k)
        lower += k - row["minCorrect"]
        upper += k - row["maxCorrect"]
        row["minCorrect"] = row["maxCorrect"] = k

    required = (target * total + target_scale - 1) // target_scale
    verdict = "pass" if lower >= required else "fail" if upper < required else "unresolved"
    result = {"observations": total, "minCorrect": lower, "maxCorrect": upper,
              "requiredCorrect": required, "verdict": verdict, "shards": reports}
    if show_minimum:
        chosen = None
        if verdict != "unresolved":
            passing = verdict == "pass"
            gains = {name: change[0 if passing else 1] for name, change in corrections.items()}
            slack = lower - required if passing else required - 1 - upper
            chosen = minimum_corrections(gains, sum(gains.values()) - slack)
        result["minimumExactCorrections"] = chosen
    if verdict == "unresolved":
        uncertain = [name for name, row in reports.items() if row["minCorrect"] != row["maxCorrect"]]
        if len(uncertain) == 1:
            name = uncertain[0]
            known_correct = lower - reports[name]["minCorrect"]
            result["lastWorkerQuestion"] = {"shard": name, "atLeastCorrect": required - known_correct}
    if answer_at_least is not None:
        name, cutoff, answer = answer_at_least
        question = result.get("lastWorkerQuestion")
        if not question or name != question["shard"] or cutoff != str(question["atLeastCorrect"]):
            raise ValueError("Reply must match the outstanding shard and at-least count")
        row = reports[name]
        bound = question["atLeastCorrect"]
        if answer == "yes":
            result["minCorrect"] += bound - row["minCorrect"]
            row["minCorrect"] = bound
            result["verdict"] = "pass"
        elif answer == "no":
            result["maxCorrect"] -= row["maxCorrect"] - (bound - 1)
            row["maxCorrect"] = bound - 1
            result["verdict"] = "fail"
        else:
            raise ValueError("Expected yes or no for the at-least reply")
        del result["lastWorkerQuestion"]
    if suggest_next and result["verdict"] == "unresolved":
        # A smaller upper-minus-lower span leaves less uncertainty to remove.
        widths = {name: row["maxCorrect"] - row["minCorrect"] for name, row in reports.items()}
        name = min(widths, key=lambda key: (-widths[key], key))
        result["nextExactShard"] = {"shard": name, "rangeWidth": widths[name]}
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--threshold", required=True, help="minimum pooled percent, inclusive")
    parser.add_argument("--rounding", choices=ROUNDING_RULES, default="half-up",
                        help="default display rule; either allows half-up or half-even independently per shard")
    parser.add_argument("--shard-rounding", nargs=2, action="append", default=[], metavar=("ID", "RULE"),
                        help="override the display rule for one shard (half-up, half-even, either or truncate)")
    parser.add_argument("--shard", nargs=3, action="append", default=[],
                        metavar=("ID", "PERCENT", "TOTAL"),
                        help="repeat per disjoint shard; keep displayed decimal places, including trailing zeros")
    parser.add_argument("--complement", nargs=2, action="append", default=[], metavar=("ID", "PERCENT"),
                        help="independently displayed nonqualifying percentage for a rounded shard, using its display rule")
    parser.add_argument("--exact-shard", nargs=3, action="append", default=[], metavar=("ID", "CORRECT", "TOTAL"),
                        help="include an exact count and positive denominator from one disjoint shard")
    parser.add_argument("--missing-shard", nargs=2, action="append", default=[], metavar=("ID", "TOTAL"),
                        help="include a disjoint shard with known positive size and no reported percentage")
    parser.add_argument("--expect-shard", nargs=2, action="append", metavar=("ID", "TOTAL"),
                        help="check all reported shard IDs and denominators against this complete assignment roster; repeat per shard")
    parser.add_argument("--correct", nargs=2, action="append", default=[], metavar=("ID", "COUNT"),
                        help="apply an exact count to a rounded or missing shard; repeat for other IDs")
    parser.add_argument("--answer-at-least", action="append", default=[], nargs=3, metavar=("ID", "COUNT", "YES_OR_NO"),
                        help="apply yes or no to the reported lastWorkerQuestion; repeated replies must agree on ID, count and answer")
    parser.add_argument("--suggest-next", action="store_true",
                        help="when unresolved, suggest the exact shard count with the widest range; ties use shard ID order")
    parser.add_argument("--minimum-corrections", action="store_true",
                        help="list a smallest subset of --correct IDs sufficient for the verdict with the original shard reports; null if an exact-only verdict is unavailable")
    parser.add_argument("--require-pass", action="store_true",
                        help="print the report and exit 3 if the pooled verdict is fail or unresolved")
    args = parser.parse_args()
    if not (args.shard or args.missing_shard or args.exact_shard):
        parser.error('supply at least one --shard, --exact-shard or --missing-shard')
    try:
        replies = {tuple(reply) for reply in args.answer_at_least}
        if len(replies) > 1:
            raise ValueError("Conflicting --answer-at-least replies for one outstanding question")
        result = summarize(args.shard, args.threshold, args.rounding, args.correct, args.missing_shard,
                           args.exact_shard, next(iter(replies), None), args.suggest_next, args.minimum_corrections,
                           shard_rounding=args.shard_rounding, complements=args.complement)
        if args.expect_shard:
            expected = {}
            for name, size in args.expect_shard:
                if not name.strip() or name in expected or not re.fullmatch(r"[0-9]+", size) or int(size) < 1:
                    raise ValueError(f"Expected a unique roster ID and positive total, got {name!r} {size!r}")
                expected[name] = int(size)
            reports = result["shards"]
            missing = sorted(expected.keys() - reports.keys())
            extra = sorted(reports.keys() - expected.keys())
            if missing or extra:
                raise ValueError(f"Roster mismatch: missing {missing!r}, unexpected {extra!r}")
            for name, size in expected.items():
                actual = reports[name]["observations"]
                if actual != size:
                    raise ValueError(f"{name!r}: roster expects {size} observations, report has {actual}")
        print(json.dumps(result, indent=2))
        if args.require_pass and result["verdict"] != "pass":
            parser.exit(3)
    except ValueError as error:
        parser.exit(1, f"Could not check accuracy: {error}\n")
