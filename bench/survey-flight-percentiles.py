"""Compare monthly flight delay targets with carrier-level summaries."""
import argparse
import csv
import hashlib
from collections import Counter, defaultdict
from pathlib import Path
from statistics import mean


def rank95(n):
    return (95 * n + 99) // 100


def p95(values):
    return sorted(values)[rank95(len(values)) - 1]


def audit(path, target):
    expected = "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError("Expected the pinned nycflights13 flights.csv")
    months = defaultdict(lambda: defaultdict(list))
    missing = Counter()
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            month = int(row["month"])
            if not row["dep_delay"]:
                missing[month] += 1
                continue
            months[month][row["carrier"]].append(int(row["dep_delay"]))

    print("month observed at_or_below pooled_p95 carrier_mean_p95 missing all_rows_rank all_rows_verdict")
    total = disagreements = 0
    for month, carriers in sorted(months.items()):
        delays = [value for shard in carriers.values() for value in shard]
        total += len(delays)
        below = sum(sum(value <= target for value in shard) for shard in carriers.values())
        pooled = p95(delays)
        carrier_mean = mean(p95(shard) for shard in carriers.values())
        if (below >= rank95(len(delays))) != (pooled <= target):
            raise ValueError(f"Month {month}: threshold count {below}/{len(delays)} "
                             f"disagrees with pooled p95 {pooled} at target {target}")
        disagreements += (carrier_mean <= target) != (pooled <= target)
        full_rank = rank95(len(delays) + missing[month])
        if below >= full_rank:
            verdict = "pass"
        elif below + missing[month] < full_rank:
            verdict = "fail"
        else:
            verdict = "undetermined"
        print(month, len(delays), below, pooled, f"{carrier_mean:.2f}",
              missing[month], full_rank, verdict)
    print(f"{total} observed; {sum(missing.values())} missing; {disagreements} mean-based verdicts differ")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--target", type=int, default=60, help="maximum p95 delay in minutes")
    args = parser.parse_args()
    audit(args.csv, args.target)
