"""Count candidate matches for a queue of rows against a separate lookup CSV."""
import argparse
import csv
import json
from heapq import nsmallest
from collections import Counter
from pathlib import Path


def keys(path, fields, *, unique_id=None):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        header = next(reader, [])
        for field in fields:
            if header.count(field) != 1:
                raise ValueError(f"{path}: expected exactly one header named {field!r}")
        columns = [header.index(field) for field in fields]
        if unique_id is not None:
            id_column = header.index(unique_id)
            seen = set()
        for row in reader:
            if not row:
                if len(header) != 1:
                    continue
                row = [""]
            if len(row) != len(header):
                raise ValueError(f"{path}:{reader.line_num}: expected {len(header)} fields, got {len(row)}")
            if unique_id is not None:
                row_id = row[id_column]
                if not row_id or row_id in seen:
                    reason = "duplicate ID" if row_id else "empty ID"
                    raise ValueError(f"{path}:{reader.line_num}: {reason}, expected unique nonempty values in {unique_id!r}")
                seen.add(row_id)
            yield tuple(row[column] for column in columns)


def audit(queue, lookup, fields, lookup_fields=None, *, top_unmatched=0, distinct_keys=False, top_expansion=0,
          index_queue=False, ambiguous_ids=None, ambiguous_lookup_ids=None, distinguish_by=None, one_match_ids=None,
          one_match_pairs=None, one_match_counts=None, cover_unmatched=None, diagnose_padding=False, reviewed_keys=None, diagnose_components=False,
          verify_field=None, retry_ids=None):
    if retry_ids is not None and verify_field is None:
        raise ValueError("--retry-ids requires --verify-field")
    if reviewed_keys is not None and not top_unmatched and cover_unmatched is None:
        raise ValueError("--reviewed-keys requires --top-unmatched or --cover-unmatched")
    if cover_unmatched is not None and cover_unmatched < 1:
        raise ValueError("--cover-unmatched must be positive")
    if top_unmatched < 0:
        raise ValueError("--top-unmatched must be nonnegative")
    if top_expansion < 0:
        raise ValueError("--top-expansion must be nonnegative")
    if index_queue and distinct_keys:
        raise ValueError("--distinct-keys requires the full lookup index")
    if diagnose_components and len(fields) < 2:
        raise ValueError("--diagnose-components requires a composite key")
    component_values = [set() for _ in fields] if diagnose_components else []
    components_only = 0
    candidates = Counter()
    blank_lookup = 0
    if lookup_fields is None:
        lookup_fields = fields
    same_keys = str(queue) == str(lookup) and fields == lookup_fields
    queued = Counter(keys(queue, fields)) if index_queue and not same_keys else None
    lookup_rows = 0
    for key in keys(lookup, lookup_fields):
        lookup_rows += 1
        if "" in key:
            blank_lookup += 1
            continue
        for i, values in enumerate(component_values):
            values.add(key[i])
        if queued is None or key in queued:
            candidates[key] += 1

    unique_uses = Counter()
    matched_keys = set()
    unmatched = Counter()
    expanding = Counter()
    empty = zero = one = many = pairs = 0
    if same_keys:
        queue_counts = candidates.items()
        empty = blank_lookup
    elif queued is not None:
        queue_counts = queued.items()
    else:
        queue_counts = ((key, 1) for key in keys(queue, fields))
    for key, frequency in queue_counts:
        if "" in key:
            empty += frequency
            continue
        count = candidates[key]
        pairs += frequency * count
        if distinct_keys and count:
            matched_keys.add(key)
        if count == 0:
            zero += frequency
            if diagnose_components and all(key[i] in values for i, values in enumerate(component_values)):
                components_only += frequency
            if top_unmatched or distinct_keys or cover_unmatched is not None or diagnose_padding:
                unmatched[key] += frequency
        elif count == 1:
            one += frequency
            if one_match_counts is not None:
                unique_uses[key] += frequency
        else:
            many += frequency
            if distinguish_by is not None or top_expansion or ambiguous_ids is not None or ambiguous_lookup_ids is not None:
                expanding[key] += frequency
    report = {"queueRows": empty + zero + one + many, "lookupRows": lookup_rows,
            "incompleteQueueKeys": empty, "incompleteLookupKeys": blank_lookup,
            "zeroMatches": zero, "oneMatch": one, "multipleMatches": many, "candidatePairs": pairs}
    if verify_field is not None:
        claimed_field, source_field = verify_field
        source_values = {}
        for row in keys(lookup, [*lookup_fields, source_field]):
            key = row[:-1]
            if candidates[key] == 1:
                source_values[key] = row[-1]
        verified = {"agree": 0, "differ": 0, "missingValue": 0}
        queue_fields = [*fields, claimed_field]
        if retry_ids is not None:
            queue_fields.append(retry_ids)
            report["retryIds"] = []
        for row in keys(queue, queue_fields, unique_id=retry_ids):
            key, value = row[:len(fields)], row[len(fields)]
            if key in source_values:
                source_value = source_values[key]
                if value and value == source_value:
                    verified["agree"] += 1
                    continue
                if value and source_value:
                    verified["differ"] += 1
                else:
                    verified["missingValue"] += 1
            if retry_ids is not None:
                report["retryIds"].append(row[-1])
        report["uniqueMatchEvidence"] = verified
    if distinct_keys:
        report["distinctKeys"] = {"queue": len(matched_keys) + len(unmatched), "lookup": len(candidates),
                                  "matched": len(matched_keys)}
    if diagnose_components:
        report["unmatchedByComponent"] = {"allPresentSeparately": components_only,
                                          "someAbsent": zero - components_only}
    if diagnose_padding:
        trimmed_queue = Counter()
        for key, frequency in unmatched.items():
            trimmed_queue[tuple(part.strip() for part in key)] += frequency
        trimmed_matches = Counter()
        if trimmed_queue:
            for key in keys(lookup, lookup_fields):
                trimmed = tuple(part.strip() for part in key)
                if "" not in trimmed and trimmed in trimmed_queue:
                    trimmed_matches[trimmed] += 1
        outcomes = {"incomplete": 0, "zeroMatches": 0, "oneMatch": 0, "multipleMatches": 0}
        for trimmed, frequency in trimmed_queue.items():
            count = trimmed_matches[trimmed]
            if "" in trimmed:
                category = "incomplete"
            elif count > 1:
                category = "multipleMatches"
            else:
                category = "oneMatch" if count else "zeroMatches"
            outcomes[category] += frequency
        report["unmatchedAfterTrimming"] = outcomes
    if top_unmatched:
        report["distinctUnmatchedKeys"] = len(unmatched)
    if reviewed_keys is not None:
        excluded_keys = excluded_rows = 0
        for key in keys(reviewed_keys, fields):
            frequency = unmatched.pop(key, 0)
            if frequency:
                excluded_keys += 1
                excluded_rows += frequency
        report["reviewedUnmatched"] = {"keys": excluded_keys, "rows": excluded_rows,
                                       "remainingKeys": len(unmatched)}
    if top_unmatched:
        ranked = nsmallest(top_unmatched, unmatched, key=lambda k: (-unmatched[k], k))
        report["topUnmatched"] = [{"key": list(k), "rows": unmatched[k]} for k in ranked]
    if cover_unmatched is not None:
        selected = []
        covered = 0
        for key in sorted(unmatched, key=lambda k: (-unmatched[k], k)):
            selected.append({"key": list(key), "rows": unmatched[key]})
            covered += unmatched[key]
            if covered >= cover_unmatched:
                break
        report["unmatchedCoverage"] = {"targetRows": cover_unmatched, "coveredRows": covered,
                                       "targetReached": covered >= cover_unmatched, "keys": selected}
    if top_expansion:
        def extra_rows(key):
            return expanding[key] * (candidates[key] - 1)

        ranked = nsmallest(top_expansion, expanding, key=lambda k: (-extra_rows(k), k))
        report["extraMatchRows"] = pairs - one - many
        report["topExpansion"] = [{"key": list(k), "queueRows": expanding[k],
                                   "lookupRows": candidates[k], "extraRows": extra_rows(k)} for k in ranked]
    if distinguish_by is not None:
        values = {key: Counter() for key in expanding}
        missing = set()
        repeated = set()
        for *parts, value in keys(lookup, [*lookup_fields, distinguish_by]):
            key = tuple(parts)
            if key not in values:
                continue
            if value == "":
                missing.add(key)
            else:
                values[key][value] += 1
                if values[key][value] == 2:
                    repeated.add(key)
        resolved = values.keys() - missing - repeated
        unique_rows = {key: sum(n == 1 for n in counts.values()) for key, counts in values.items()}
        report["distinguishingField"] = {
            "column": distinguish_by, "ambiguousKeys": len(values), "fullyDistinguishedKeys": len(resolved),
            "fullyDistinguishedQueueRows": sum(expanding[key] for key in resolved),
            "ambiguousLookupRows": sum(candidates[key] for key in expanding),
            "uniquelyIdentifiableLookupRows": sum(unique_rows.values()),
            "partiallyDistinguishedKeys": sum(0 < n < candidates[key] for key, n in unique_rows.items()),
            "unresolvedKeys": {
                "missingOnly": len(missing - repeated), "repeatedNonemptyOnly": len(repeated - missing),
                "missingAndRepeatedNonempty": len(missing & repeated),
            },
        }
    if one_match_counts is not None:
        counts = []
        for *parts, row_id in keys(lookup, [*lookup_fields, one_match_counts], unique_id=one_match_counts):
            frequency = unique_uses[tuple(parts)]
            if frequency:
                counts.append([row_id, frequency])
        report["oneMatchCounts"] = counts
    if one_match_pairs is not None:
        queue_id, lookup_id = one_match_pairs
        only_candidate = {}
        for *parts, row_id in keys(lookup, [*lookup_fields, lookup_id], unique_id=lookup_id):
            key = tuple(parts)
            if candidates[key] == 1:
                only_candidate[key] = row_id
        report["oneMatchPairs"] = [
            [row_id, only_candidate[tuple(parts)]]
            for *parts, row_id in keys(queue, [*fields, queue_id], unique_id=queue_id)
            if tuple(parts) in only_candidate
        ]
    if one_match_ids is not None:
        report["oneMatchIds"] = [
            row_id for *parts, row_id in keys(queue, [*fields, one_match_ids], unique_id=one_match_ids)
            if candidates[tuple(parts)] == 1
        ]
    for path, key_fields, id_field, output in (
        (queue, fields, ambiguous_ids, "ambiguousIds"),
        (lookup, lookup_fields, ambiguous_lookup_ids, "ambiguousLookupIds"),
    ):
        if id_field is None:
            continue
        ids = []
        for *key, row_id in keys(path, [*key_fields, id_field], unique_id=id_field):
            if tuple(key) in expanding:
                ids.append(row_id)
        report[output] = ids
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("queue", type=Path)
    parser.add_argument("lookup", type=Path)
    parser.add_argument("--key", action="append", default=[], help="shared column name; repeat for composite keys")
    parser.add_argument("--key-pair", nargs=2, action="append", default=[], metavar=("QUEUE", "LOOKUP"),
                        help="match differently named columns; repeat for composite keys")
    parser.add_argument("--retry-ids", metavar="QUEUE_ID_COLUMN",
                        help="with --verify-field, list unverified ticket IDs in queue order; IDs must be unique and nonempty")
    parser.add_argument("--verify-field", nargs=2, metavar=("CLAIM_COLUMN", "SOURCE_COLUMN"),
                        help="compare literal nonempty values after a unique key match; exit 3 unless every queue row agrees")
    parser.add_argument("--diagnose-components", action="store_true",
                        help="split exact misses by whether every component occurs in its column of a complete lookup key")
    parser.add_argument("--diagnose-padding", action="store_true",
                        help="recheck exact zero-match rows after stripping outer whitespace from both sets of keys")
    parser.add_argument("--top-unmatched", type=int, default=0, metavar="N",
                        help="list up to N complete unmatched keys by queue-row count, then key")
    parser.add_argument("--reviewed-keys", type=Path, metavar="CSV",
                        help="exclude already reviewed key tuples from unmatched shortlists using queue column names")
    parser.add_argument("--cover-unmatched", type=int, metavar="ROWS",
                        help="list the fewest complete unmatched keys covering at least ROWS queue rows")
    parser.add_argument("--top-expansion", type=int, default=0, metavar="N",
                        help="rank matched keys by extra output rows beyond one match per queued row")
    parser.add_argument("--one-match-counts", metavar="LOOKUP_ID_COLUMN",
                        help="list [lookup ID, uniquely matched queue rows] for used records in lookup order")
    parser.add_argument("--one-match-pairs", nargs=2, metavar=("QUEUE_ID_COLUMN", "LOOKUP_ID_COLUMN"),
                        help="list [queue ID, lookup ID] for each uniquely matched queue row in queue order")
    parser.add_argument("--one-match-ids", metavar="QUEUE_ID_COLUMN",
                        help="list queue row IDs with exactly one lookup match, in queue order")
    parser.add_argument("--ambiguous-ids", metavar="QUEUE_ID_COLUMN",
                        help="list queue row IDs needing disambiguation in input order")
    parser.add_argument("--ambiguous-lookup-ids", metavar="LOOKUP_ID_COLUMN",
                        help="list lookup row IDs for queued keys with multiple candidates, in lookup order")
    parser.add_argument("--distinguish-by", metavar="LOOKUP_COLUMN",
                        help="count ambiguous queued keys whose candidates have distinct nonempty values in this column")
    indexing = parser.add_mutually_exclusive_group()
    indexing.add_argument("--index-queue", action="store_true",
                          help="retain only requested keys when scanning a large lookup for a small queue")
    indexing.add_argument("--distinct-keys", action="store_true",
                        help="count distinct complete queue keys, lookup keys and keys common to both")
    gate = parser.add_mutually_exclusive_group()
    gate.add_argument("--require-at-most-one-match", action="store_true",
                      help="exit 3 if any queued row has multiple candidates; allow unmatched or incomplete keys")
    gate.add_argument("--require-one-match", action="store_true",
                        help="exit 3 if any queue row lacks exactly one lookup candidate")
    args = parser.parse_args()
    if not args.key and not args.key_pair:
        parser.error("supply at least one --key or --key-pair")
    try:
        report = audit(args.queue, args.lookup,
                       args.key + [q for q, _ in args.key_pair],
                       args.key + [d for _, d in args.key_pair], top_unmatched=args.top_unmatched, cover_unmatched=args.cover_unmatched,
                       diagnose_components=args.diagnose_components, reviewed_keys=args.reviewed_keys, diagnose_padding=args.diagnose_padding, distinct_keys=args.distinct_keys, top_expansion=args.top_expansion, index_queue=args.index_queue,
                       ambiguous_ids=args.ambiguous_ids, ambiguous_lookup_ids=args.ambiguous_lookup_ids,
                       distinguish_by=args.distinguish_by, one_match_ids=args.one_match_ids,
                       one_match_pairs=args.one_match_pairs, one_match_counts=args.one_match_counts, verify_field=args.verify_field,
                       retry_ids=args.retry_ids)
    except (ValueError, OSError, csv.Error) as error:
        parser.exit(1, f"Could not audit lookup: {error}\n")
    print(json.dumps(report))
    if args.verify_field and report["uniqueMatchEvidence"]["agree"] != report["queueRows"]:
        parser.exit(3)
    if args.require_at_most_one_match and report["multipleMatches"]:
        parser.exit(3)
    if args.require_one_match and report["oneMatch"] != report["queueRows"]:
        parser.exit(3)
