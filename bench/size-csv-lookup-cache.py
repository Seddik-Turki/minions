"""Measure a fixed LRU cache or find the smallest cache that meets a target on an ordered CSV trace."""
import argparse
import csv
import json
import runpy
from collections import OrderedDict
from itertools import groupby
from operator import itemgetter
from pathlib import Path

read_keys = runpy.run_path(str(Path(__file__).with_name("check-csv-lookup.py")))["keys"]


def cache_hit(cache, key, capacity):
    if key in cache:
        cache.move_to_end(key)
        return True
    if capacity:
        if len(cache) == capacity:
            cache.popitem(last=False)
        cache[key] = None
    return False


def count_misses(trace, capacity):
    cache = OrderedDict()
    return sum(1 for key in trace if not cache_hit(cache, key, capacity))


def measure_tiers(path, fields, worker_field, private_slots, shared_slots, reset_on=None, by_worker=False, worker_slots=None):
    overrides = {} if worker_slots is None else dict(worker_slots)
    if any(not name or type(n) is not int or n < 0 for name, n in overrides.items()):
        raise ValueError("worker capacities require nonempty names and nonnegative integer slots")
    if min(private_slots, shared_slots) < 0 or not fields or len(set(fields)) != len(fields):
        raise ValueError("expected nonnegative tier sizes and distinct key columns")
    columns = [*fields, worker_field]
    if reset_on is not None:
        columns.append(reset_on)
    label = itemgetter(-1) if reset_on is not None else lambda row: None
    requests = incomplete = sessions = forwarded = reads = 0
    breakdown = {}
    for _, rows in groupby(read_keys(path, columns), label):
        sessions += 1
        workers = {}
        shared = OrderedDict()
        for row in rows:
            key = row[:len(fields)]
            if "" in key:
                incomplete += 1
                continue
            owner = row[len(fields)]
            if owner == "":
                raise ValueError(f"{path}: empty worker in {worker_field!r} for {key!r}")
            requests += 1
            if by_worker and owner not in breakdown:
                breakdown[owner] = {"privateHits": 0, "sharedHits": 0, "lookups": 0}
            capacity = overrides.get(owner, private_slots)
            if capacity:
                if owner not in workers:
                    workers[owner] = OrderedDict()
                if cache_hit(workers[owner], key, capacity):
                    if by_worker:
                        breakdown[owner]["privateHits"] += 1
                    continue
            forwarded += 1
            shared_hit = cache_hit(shared, key, shared_slots)
            reads += int(not shared_hit)
            if by_worker:
                breakdown[owner]["sharedHits" if shared_hit else "lookups"] += 1
    report = {"privateSlotsPerWorker": private_slots, "sharedSlots": shared_slots,
            "requests": requests, "incompleteRows": incomplete, "sessions": sessions,
            "privateHits": requests - forwarded, "forwarded": forwarded,
            "sharedHits": forwarded - reads, "lookups": reads}
    if overrides:
        report["privateSlotOverrides"] = overrides
    if by_worker:
        for counts in breakdown.values():
            counts["forwarded"] = counts["sharedHits"] + counts["lookups"]
            counts["requests"] = counts["privateHits"] + counts["forwarded"]
        report["byWorker"] = breakdown
    return report


def measure_byte_cache(path, fields, capacity, size_field, reset_on=None, max_entry_bytes=None):
    if max_entry_bytes is not None and max_entry_bytes < 0:
        raise ValueError("maximum entry bytes must be nonnegative")
    admission_limit = capacity if max_entry_bytes is None else min(capacity, max_entry_bytes)
    if capacity < 0 or not fields or len(set(fields)) != len(fields):
        raise ValueError("expected a nonnegative byte capacity and distinct key columns")
    columns = [*fields, size_field]
    if reset_on is not None:
        columns.append(reset_on)
    label = itemgetter(-1) if reset_on is not None else lambda row: None
    requests = incomplete = sessions = misses = fetched = bypasses = 0
    for _, rows in groupby(read_keys(path, columns), label):
        sessions += 1
        cache = OrderedDict()
        sizes = {}
        used = 0
        for row in rows:
            key = row[:len(fields)]
            if "" in key:
                incomplete += 1
                continue
            raw = row[len(fields)]
            if not raw.isascii() or not raw.isdecimal():
                raise ValueError(f"{path}: expected nonnegative bytes in {size_field!r} for {key!r}")
            size = int(raw)
            if sizes.setdefault(key, size) != size:
                raise ValueError(f"{path}: conflicting byte sizes for {key!r} within a session")
            requests += 1
            if key in cache:
                cache.move_to_end(key)
                continue
            misses += 1
            fetched += size
            if size > admission_limit:
                bypasses += 1
                continue
            while used + size > capacity:
                _, removed = cache.popitem(last=False)
                used -= removed
            cache[key] = size
            used += size
    policy = {} if max_entry_bytes is None else {"maxEntryBytes": max_entry_bytes}
    return {**policy, "capacityBytes": capacity, "requests": requests, "incompleteRows": incomplete,
            "sessions": sessions, "lookups": misses, "hits": requests - misses,
            "fetchedBytes": fetched, "oversizeBypasses": bypasses}


def measure_handoffs(path, fields, slots, reset_on, retain):
    if not fields or len(set(fields)) != len(fields):
        raise ValueError("expected distinct key columns")
    if not 0 <= retain <= slots:
        raise ValueError("retained entries must be between zero and the fixed slot count")
    cache = OrderedDict()
    sessions = requests = incomplete = misses = transferred = reused = 0
    for _, group in groupby(read_keys(path, [*fields, reset_on]), itemgetter(-1)):
        sessions += 1
        while len(cache) > retain:
            cache.popitem(last=False)
        inherited = set(cache)
        transferred += len(inherited)
        for row in group:
            key = row[:-1]
            if "" in key:
                incomplete += 1
                continue
            requests += 1
            hit = cache_hit(cache, key, slots)
            if not hit:
                misses += 1
            if key in inherited:
                reused += int(hit)
                inherited.remove(key)
    return dict(slots=slots, retainOnReset=retain, sessions=sessions, requests=requests,
                incompleteRows=incomplete, hits=requests - misses, lookups=misses,
                transferredEntries=transferred, reusedTransferredEntries=reused)


def size_cache(path, fields, budget=None, reset_on=None, session_hit_percent=None, slots=None):
    if sum(value is not None for value in (budget, session_hit_percent, slots)) != 1:
        raise ValueError("choose one lookup budget, per-session hit percentage, or fixed slot count")
    if slots is not None and slots < 0:
        raise ValueError("fixed slot count must be nonnegative")
    if session_hit_percent is not None and not 0 <= session_hit_percent <= 100:
        raise ValueError("per-session hit percentage must be between 0 and 100")
    if (budget is not None and budget < 0) or len(set(fields)) != len(fields) or not fields:
        raise ValueError("expected a nonnegative budget and distinct key columns")
    identifiers = {}
    incomplete = requests = 0

    def complete_keys(rows, session_keys):
        nonlocal incomplete, requests
        for row in rows:
            key = row[:-1] if reset_on is not None else row
            if "" in key:
                incomplete += 1
            else:
                requests += 1
                identifier = identifiers.setdefault(key, len(identifiers))
                if session_keys is not None:
                    session_keys.add(identifier)
                yield identifier

    columns = [*fields, reset_on] if reset_on is not None else fields
    rows = read_keys(path, columns)
    session_label = itemgetter(-1) if reset_on is not None else lambda row: None
    sessions = []
    minimum_lookups = misses = session_count = 0
    for _, group in groupby(rows, session_label):
        session_count += 1
        session_keys = set() if reset_on is not None else None
        keys = complete_keys(group, session_keys)
        if slots is None:
            sessions.append(list(keys))
        else:
            misses += count_misses(keys, slots)
        if session_keys is not None:
            minimum_lookups += len(session_keys)

    def lookups(capacity):
        if capacity == 0:
            return [len(trace) for trace in sessions]
        return [count_misses(trace, capacity) for trace in sessions]

    distinct = len(identifiers)
    report = {"requests": requests, "incompleteRows": incomplete, "distinctKeys": distinct}
    if slots is None:
        report.update(lookupBudget=budget, minimumSlots=None, lookups=None, lookupsWithOneFewerSlot=None)
    if reset_on is None:
        minimum_lookups = distinct
    else:
        report.update(sessions=session_count, minimumPossibleLookups=minimum_lookups)
    if slots is not None:
        report.update(slots=slots, lookups=misses, hits=requests - misses,
                      repeatLookups=misses - minimum_lookups)
        return report

    limits = None
    if session_hit_percent is not None:
        del report["lookupBudget"]
        report["minimumSessionHitPercent"] = session_hit_percent
        limits = [len(trace) * (100 - session_hit_percent) // 100 for trace in sessions]
        if any(len(set(trace)) > limit for trace, limit in zip(sessions, limits)):
            return report
    elif budget < minimum_lookups:
        return report

    def fits(counts):
        if limits is None:
            return sum(counts) <= budget
        return all(count <= limit for count, limit in zip(counts, limits))

    low, high = 0, distinct
    while low < high:
        middle = (low + high) // 2
        if fits(lookups(middle)):
            high = middle
        else:
            low = middle + 1
    report.update(minimumSlots=low, lookups=sum(lookups(low)),
                  lookupsWithOneFewerSlot=sum(lookups(low-1)) if low else None)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--key", action="append", required=True, help="exact column name (repeat for a composite key)")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--min-session-hit-percent", type=int, metavar="PERCENT",
                        help="minimum integer hit percentage in each nonempty lookup session")
    target.add_argument("--slots", type=int, help="measure hits and misses at this fixed cache capacity")
    target.add_argument("--tier-slots", type=int, nargs=2, metavar=("PRIVATE", "SHARED"),
                        help="measure one private cache per worker and a shared cache on private misses")
    parser.add_argument("--worker-slots", nargs=2, action="append", metavar=("WORKER", "SLOTS"),
                        help="override the private slot count for an exact worker name (repeatable)")
    parser.add_argument("--by-worker", action="store_true", help="include each worker's totals across sessions")
    parser.add_argument("--worker-column", help="column identifying the worker for --tier-slots")
    target.add_argument("--lookup-budget", type=int, help="maximum permitted cache misses")
    target.add_argument("--capacity-bytes", type=int, help="limit cached payload bytes with LRU eviction")
    parser.add_argument("--max-entry-bytes", type=int, help="bypass larger payloads even if they fit in the cache")
    parser.add_argument("--size-column", help="nonnegative integer payload bytes for each complete key")
    parser.add_argument("--retain-on-reset", type=int, metavar="N",
                        help="carry the N most recent entries into each new fixed-slot session")
    parser.add_argument("--reset-on", metavar="COLUMN", help="start a cold cache whenever this column changes")
    args = parser.parse_args()
    overrides = {}
    if args.retain_on_reset is not None and (args.slots is None or args.reset_on is None):
        parser.error("--retain-on-reset requires --slots and --reset-on")
    for name, count in args.worker_slots or []:
        if args.tier_slots is None:
            parser.error("--worker-slots requires --tier-slots")
        if not name or name in overrides or not count.isascii() or not count.isdecimal():
            parser.error("--worker-slots requires a unique nonempty worker name and nonnegative integer capacity")
        try:
            overrides[name] = int(count)
        except ValueError:
            parser.error("--worker-slots capacity exceeds the integer conversion limit")
    if args.by_worker and args.tier_slots is None:
        parser.error("--by-worker requires --tier-slots")
    if (args.tier_slots is None) != (args.worker_column is None):
        parser.error("--tier-slots and --worker-column must be used together")
    if args.max_entry_bytes is not None and args.capacity_bytes is None:
        parser.error("--max-entry-bytes requires --capacity-bytes")
    if (args.capacity_bytes is None) != (args.size_column is None):
        parser.error("--capacity-bytes and --size-column must be used together")
    try:
        if args.retain_on_reset is not None:
            report = measure_handoffs(args.csv, args.key, args.slots, args.reset_on, args.retain_on_reset)
        elif args.tier_slots is not None:
            report = measure_tiers(args.csv, args.key, args.worker_column, *args.tier_slots,
                                   reset_on=args.reset_on, by_worker=args.by_worker, worker_slots=overrides)
        elif args.capacity_bytes is not None:
            report = measure_byte_cache(args.csv, args.key, args.capacity_bytes, args.size_column,
                                        args.reset_on, args.max_entry_bytes)
        else:
            report = size_cache(args.csv, args.key, args.lookup_budget, args.reset_on,
                                args.min_session_hit_percent, args.slots)
    except (ValueError, OSError, csv.Error) as error:
        parser.exit(1, f"Could not size cache: {error}\n")
    print(json.dumps(report))
