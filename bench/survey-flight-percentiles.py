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


def verify_export(path):
    expected = "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError("Expected the pinned nycflights13 flights.csv")


def audit(path, target):
    verify_export(path)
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



def airport_schedules(path, target):
    verify_export(path)
    sizes, late = defaultdict(Counter), defaultdict(Counter)
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            if row["dep_delay"]:
                day = (int(row["month"]), int(row["day"]))
                airport = row["origin"]
                sizes[day][airport] += 1
                late[day][airport] += int(row["dep_delay"]) > target

    print("order batches replies rounds days_after_1_reply days_after_2_replies days_after_3_replies")
    for policy, batches in (("alphabetical", (1, 1, 1)), ("largest", (1, 1, 1)),
                            ("largest", (1, 2)), ("largest", (2, 1)), ("largest", (3,))):
        replies = rounds = 0
        settled = Counter()
        for day, counts in sizes.items():
            order = sorted(counts)
            if policy == "largest":
                order.sort(key=counts.get, reverse=True)
            if len(order) != sum(batches):
                raise ValueError(f"{day}: expected three reporting airports")
            remaining = sum(counts.values())
            allowance = remaining - rank95(remaining)
            seen = start = 0
            for width in batches:
                batch = order[start:start + width]
                start += width
                rounds += 1
                replies += width
                remaining -= sum(counts[a] for a in batch)
                seen += sum(late[day][a] for a in batch)
                if seen > allowance or seen + remaining <= allowance:
                    if (seen <= allowance) != (sum(late[day].values()) <= allowance):
                        raise ValueError(f"{day}: partial verdict disagrees with full count")
                    settled[start] += 1
                    break
        print(policy, "+".join(map(str, batches)), replies, rounds,
              settled[1], settled[2], settled[3])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--target", type=int, default=60, help="maximum p95 delay in minutes")
    parser.add_argument("--airport-schedules", action="store_true", help="compare daily airport query batches")
    args = parser.parse_args()
    if args.airport_schedules:
        airport_schedules(args.csv, args.target)
    else:
        audit(args.csv, args.target)
