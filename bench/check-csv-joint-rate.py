"""Count rows satisfying every numeric cutoff, bounding the effect of empty cells."""
import argparse
from collections import Counter, defaultdict
import csv
import hashlib
from decimal import Decimal, InvalidOperation
from fractions import Fraction
import json
import sys


def finite(text):
    try:
        value = Decimal(text)
    except InvalidOperation:
        value = None
    if value is None or not value.is_finite():
        raise ValueError(f"Expected a finite number, got {text!r}")
    return value


def basis_points(percent):
    value = finite(percent)
    if not 0 <= value <= 100:
        raise ValueError("Percent must be between 0 and 100")
    if value == 0:
        return 0
    _, digits, exponent = value.as_tuple()
    places = max(0, -exponent - 2)
    if places and any(digits[-places:]):
        raise ValueError("Percent must be a multiple of 0.01")
    return int(value * 100)


def summarize(counts, target_bps):
    n = sum(counts.values())
    lower = counts["yes"]
    upper = lower + counts["unknown"]
    required = (n * target_bps + 9999) // 10000
    verdict = "empty" if not n else "pass" if lower >= required else "fail" if upper < required else "unresolved"
    return {"rows": n, "confirmedYes": lower, "confirmedNo": counts["no"],
            "unknown": counts["unknown"], "upper": upper, "required": required, "verdict": verdict}


def numeric_cell(row, index, header, line):
    if row[index] == "":
        return None
    try:
        return finite(row[index])
    except ValueError as error:
        raise ValueError(f"Line {line}, column {header[index]!r}: {error}") from error


def field_verdict(value, radius, low, high, signed_zero=False):
    if value is None or radius is None:
        return "unknown"
    left = right = value
    if radius:
        left = Fraction(value) - Fraction(radius)
        right = Fraction(value) + Fraction(radius)
        if signed_zero and value.is_zero():
            if value.is_signed():
                right = 0
            else:
                left = 0
    if (low is not None and right < low) or (high is not None and left > high):
        return "no"
    if (low is not None and left < low) or (high is not None and right > high):
        return "unknown"
    return "yes"


def index_replies(entries):
    if not isinstance(entries, list):
        raise ValueError("Expected a JSON array of field replies")
    replies = {}
    for entry in entries:
        if (not isinstance(entry, list) or len(entry) != 3
                or not isinstance(entry[0], str) or not isinstance(entry[1], str)
                or type(entry[2]) is not bool):
            raise ValueError("Expected [record ID, field name, boolean] for each field reply")
        record_id, field, passed = entry
        key = record_id, field
        if key in replies and replies[key] != passed:
            raise ValueError(f"Conflicting field replies for {key!r}")
        replies[key] = passed
    return replies


def group_roster(entries, group_by):
    if not group_by or not isinstance(entries, list):
        raise ValueError("Expected a grouped roster of [key, count] pairs with --group-by")
    sizes = {}
    for entry in entries:
        if not isinstance(entry, list) or len(entry) != 2:
            raise ValueError("Expected [key, count] in grouped roster")
        key, count = entry
        if (not isinstance(key, list) or len(key) != len(group_by)
                or not all(isinstance(part, str) for part in key)
                or type(count) is not int or count < 0):
            raise ValueError("Expected a string per grouping column and a nonnegative integer count")
        key = tuple(key)
        if key in sizes:
            raise ValueError(f"Repeated roster group: {key!r}")
        sizes[key] = count
    return sizes


def hashed_lines(stream, digest):
    for line in stream:
        digest.update(line.encode("utf-8"))
        yield line


def records(reader, header, strict_width):
    for row in reader:
        if not row:
            if len(header) == 1:
                row = [""]
            elif not strict_width:
                continue
        if len(row) != len(header):
            raise ValueError(f"Wrong field count at line {reader.line_num}")
        yield row


def export_group_roster(stream, group_by, *, strict_width=False):
    if not group_by or len(set(group_by)) != len(group_by):
        raise ValueError("Roster export requires distinct --group-by columns")
    reader = csv.reader(stream, strict=True)
    header = next(reader, [])
    for column in group_by:
        if header.count(column) != 1:
            raise ValueError(f"Expected exactly one column named {column!r}")
    indices = [header.index(column) for column in group_by]
    counts = Counter(tuple(row[i] for i in indices) for row in records(reader, header, strict_width))
    return sorted(counts.items())


def audit(stream, cutoffs, percent, group_by, *, at_most=(), expected_rows=None, expected_groups=None, error_columns=(), review_id=None, field_replies=None, bind_review=False, decision_rows=False, worker_batch=None, signed_zero=(), strict_width=False):
    if worker_batch is not None and (worker_batch < 1 or review_id is None):
        raise ValueError("--worker-batch requires a positive width and --review-id")
    if decision_rows and review_id is None:
        raise ValueError("--decision-rows requires --review-id")
    expected_digest = None
    if bind_review:
        if review_id is None:
            raise ValueError("--bind-review requires --review-id")
        if field_replies is not None:
            if not isinstance(field_replies, dict) or set(field_replies) != {"reviewSha256", "replies"}:
                raise ValueError("Expected a bound reply with reviewSha256 and replies")
            expected_digest = field_replies["reviewSha256"]
            if not isinstance(expected_digest, str) or not isinstance(field_replies["replies"], list):
                raise ValueError("Expected a digest string and a list of field replies")
            field_replies = field_replies["replies"]
    if field_replies is not None and review_id is None:
        raise ValueError("Field replies require a review ID column")
    replies = {} if field_replies is None else index_replies(field_replies)
    if expected_rows is not None:
        if expected_rows < 0:
            raise ValueError("Expected row count must be nonnegative")
        if group_by:
            raise ValueError("A total roster size cannot assign missing rows to groups")
    sizes = None if expected_groups is None else group_roster(expected_groups, group_by)
    target_bps = basis_points(percent)
    if bind_review:
        definition = ["csv-joint-rate/v1", cutoffs, at_most, error_columns, review_id,
                      group_by, target_bps, expected_rows]
        if sizes is not None:
            definition.append(sorted(sizes.items()))
        if signed_zero:
            definition.append({"signedZero": sorted(signed_zero)})
        prefix = json.dumps(definition, separators=(",", ":"), ensure_ascii=True).encode("ascii")
        digest = hashlib.sha256(prefix + bytes([0]))
        stream = hashed_lines(stream, digest)
    reader = csv.reader(stream, strict=True)
    header = next(reader, [])
    lower = {name: finite(limit) for name, limit in cutoffs}
    upper = {name: finite(limit) for name, limit in at_most}
    if not lower and not upper:
        raise ValueError("Supply at least one cutoff")
    if len(lower) != len(cutoffs) or len(upper) != len(at_most) or len(set(group_by)) != len(group_by):
        raise ValueError("Duplicate cutoff or grouping column")
    fields = list(dict.fromkeys([*lower, *upper]))
    errors = dict(error_columns)
    signed_fields = set(signed_zero)
    if len(signed_fields) != len(signed_zero) or not signed_fields.issubset(errors):
        raise ValueError("Each --signed-zero field needs a distinct --error-column mapping")
    if len(errors) != len(error_columns) or not errors.keys() <= set(fields):
        raise ValueError("Each error column mapping must name a distinct cutoff field")
    required_columns = [*fields, *group_by, *errors.values()]
    if review_id is not None:
        required_columns.append(review_id)
    for name in required_columns:
        if header.count(name) != 1:
            raise ValueError(f"Expected exactly one column named {name!r}")
    for name in lower.keys() & upper.keys():
        if lower[name] > upper[name]:
            raise ValueError(f"Lower cutoff exceeds upper cutoff for {name!r}")
    checks = [(header.index(name), header.index(errors[name]) if name in errors else None,
               lower.get(name), upper.get(name), name in signed_fields) for name in fields]
    indices = [header.index(name) for name in group_by]
    id_index = header.index(review_id) if review_id is not None else None
    seen_ids, review_rows = set(), []
    total, groups = Counter(), defaultdict(Counter)
    review_keys = []
    batch_ids = defaultdict(list)
    for row in records(reader, header, strict_width):
        if id_index is not None:
            record_id = row[id_index]
            if not record_id or record_id in seen_ids:
                raise ValueError(f"Empty or repeated review ID at line {reader.line_num}: {record_id!r}")
            seen_ids.add(record_id)
            unresolved_fields = []
        key = tuple(row[i] for i in indices)
        state = "yes"
        for index, error_index, low, high, use_sign in checks:
            value = numeric_cell(row, index, header, reader.line_num)
            radius = 0
            if error_index is not None:
                radius = numeric_cell(row, error_index, header, reader.line_num)
                if radius is not None and radius < 0:
                    raise ValueError(f"Negative error at line {reader.line_num}, column {header[error_index]!r}")
            verdict = field_verdict(value, radius, low, high, use_sign)
            if id_index is not None and verdict == "unknown":
                unresolved_fields.append(header[index])
            if verdict == "no" or state == "yes":
                state = verdict
        if id_index is not None and state == "unknown":
            remaining = []
            state = "yes"
            for field in unresolved_fields:
                answer = replies.pop((record_id, field), None)
                if answer is False:
                    state = "no"
                elif answer is None:
                    remaining.append(field)
            if remaining and state == "yes":
                state = "unknown"
                if worker_batch is None:
                    review_rows.append({"id": record_id, "fields": remaining})
                elif len(batch_ids[key]) < worker_batch:
                    batch_ids[key].append(record_id)
                if decision_rows:
                    review_keys.append(key)
        total[state] += 1
        if indices:
            groups[key][state] += 1
    if bind_review and expected_digest is not None and expected_digest != digest.hexdigest():
        raise ValueError("Review digest differs from the CSV or cutoff settings")
    if replies:
        raise ValueError(f"Reply outside original review queue: {next(iter(replies))!r}")
    received = sum(total.values())
    if sizes is not None:
        for key in groups:
            if key not in sizes:
                raise ValueError(f"Received group outside expected roster: {key!r}")
        missing_by_group = {}
        for key, expected in sizes.items():
            counts = groups[key]
            missing = expected - sum(counts.values())
            if missing < 0:
                raise ValueError(f"Received too many rows for roster group {key!r} (expected {expected})")
            missing_by_group[key] = missing
            counts["unknown"] += missing
        expected_rows = sum(sizes.values())
    if expected_rows is not None:
        if received > expected_rows:
            raise ValueError(f"Received {received} rows, exceeding expected roster size {expected_rows}")
        total["unknown"] += expected_rows - received
    result = summarize(total, target_bps)
    if bind_review:
        result["reviewSha256"] = digest.hexdigest()
    if expected_rows is not None:
        result["receivedRows"] = received
        result["missingRows"] = expected_rows - received
    if id_index is not None:
        result["reviewRows"] = review_rows
    if indices:
        result["groups"] = [{"key": key, **summarize(groups[key], target_bps)} for key in sorted(groups)]
        if sizes is not None:
            for group in result["groups"]:
                missing = missing_by_group[group["key"]]
                group["receivedRows"] = group["rows"] - missing
                group["missingRows"] = missing
    if worker_batch is not None:
        batches = []
        for group in result.get("groups", [result]):
            if group["verdict"] != "unresolved":
                continue
            key = group.get("key", ())
            ids = batch_ids[key]
            yes = group["required"] - group["confirmedYes"]
            no = group["upper"] - group["required"] + 1
            item = {"key": key, "packet": [yes, no, ids] if min(yes, no) < len(ids) else ids}
            if "missingRows" in group:
                item["missingRows"] = group["missingRows"]
            batches.append(item)
        plan = {"batches": batches}
        if bind_review:
            plan["reviewSha256"] = result["reviewSha256"]
        return plan
    if decision_rows:
        summaries = result.get("groups", [result])
        unresolved = {g.get("key", ()) for g in summaries if g["verdict"] == "unresolved"}
        result["reviewRows"] = [row for row, key in zip(review_rows, review_keys) if key in unresolved]
    return result


def passing_group_targets(report, required, group_columns, *, include_plan=False):
    """Count passing last-level groups for each observed parent key."""
    parents = defaultdict(list)
    if group_columns == 1:
        parents[()] = []
    for group in report["groups"]:
        parents[tuple(group["key"][:-1])].append(group)
    targets = []
    for key, groups in sorted(parents.items()):
        passed = sum(g["verdict"] == "pass" for g in groups)
        questions = followup_plan({"groups": groups})["questions"]
        upper = passed + len(questions)
        verdict = "pass" if passed >= required else "fail" if upper < required else "unresolved"
        target = {"key": key, "requiredGroups": required, "passingGroups": passed,
                  "maxPassingGroups": upper, "verdict": verdict}
        if verdict == "unresolved":
            for cost, count, label, plan_key in (
                    ("yesToPass", required - passed, "minimumYesRows", "passPlan"),
                    ("noToFail", upper - required + 1, "minimumNoRows", "failPlan")):
                selected = sorted(questions, key=lambda q: (q[cost], q["key"]))[:count]
                target[label] = sum(q[cost] for q in selected)
                if include_plan:
                    target[plan_key] = [{"key": q["key"], "rows": q[cost]} for q in selected]
        targets.append(target)
    return targets


def followup_plan(report, batch_cap=None):
    if batch_cap is not None and batch_cap < 1:
        raise ValueError("--batch-cap must be positive")
    groups = report.get("groups", [report])
    questions = []
    for group in groups:
        if group["verdict"] == "unresolved":
            question = {
                "key": group.get("key", []),
                "unknown": group["unknown"],
                "yesToPass": group["required"] - group["confirmedYes"],
                "noToFail": group["upper"] - group["required"] + 1,
            }
            if "missingRows" in group:
                question["missingRows"] = group["missingRows"]
                question["receivedUnknownRows"] = group["unknown"] - group["missingRows"]
            if batch_cap is not None:
                question["nextBatchRows"] = min(batch_cap, question["yesToPass"], question["noToFail"])
            questions.append(question)
    plan = {"questions": questions}
    if "reviewSha256" in report:
        plan["reviewSha256"] = report["reviewSha256"]
    if "reviewRows" in report:
        plan["reviewRows"] = report["reviewRows"]
    return plan


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file")
    parser.add_argument("--strict-width", action="store_true",
                        help="Reject blank records in multi-column CSVs instead of skipping them")
    parser.add_argument("--at-least", action="append", nargs=2, metavar=("COLUMN", "NUMBER"), default=[])
    parser.add_argument("--at-most", action="append", nargs=2, metavar=("COLUMN", "NUMBER"), default=[])
    parser.add_argument("--percent", help="Target percentage in steps of 0.01")
    parser.add_argument("--error-column", action="append", nargs=2, metavar=("FIELD", "RADIUS_COLUMN"),
                        default=[], help="Test the full inclusive value plus/minus radius interval")
    parser.add_argument("--signed-zero", action="append", default=[], metavar="FIELD",
                        help="Use the sign of rounded zero when the export preserves the original sign")
    parser.add_argument("--expected-rows", type=int, help="Full ungrouped roster size, including absent records")
    parser.add_argument("--expected-groups", metavar="JSON", help="Roster file of [[group values], expected count] pairs in --group-by column order")
    parser.add_argument("--group-by", action="append", default=[])
    parser.add_argument("--group-targets-only", action="store_true",
                        help="Return only parent targets and the review digest if requested")
    parser.add_argument("--group-target-plan", action="store_true",
                        help="List minimum-cost groups and row counts for each unresolved target direction")
    parser.add_argument("--min-passing-groups", type=int, metavar="COUNT",
                        help="Summarize how many last-level groups must pass under each parent key")
    parser.add_argument("--review-id", metavar="COLUMN", help="List unresolved received rows by unique ID and field")
    parser.add_argument("--decision-rows", action="store_true",
                        help="With --review-id, list unknown rows only for unresolved group verdicts")
    parser.add_argument("--bind-review", action="store_true", help="Bind review replies to the CSV and settings")
    parser.add_argument("--field-replies", metavar="JSON", help="Apply cumulative [ID, field, boolean] replies")
    parser.add_argument("--plan-followup", action="store_true",
                        help="Only show unresolved groups and the additional evidence needed for each verdict")
    parser.add_argument("--batch-cap", type=int, metavar="ROWS",
                        help="Limit the next batch of unknown rows for each unresolved decision")
    parser.add_argument("--worker-batch", type=int, metavar="ROWS",
                        help="Export ordered review IDs per unresolved group with useful stopping thresholds")
    parser.add_argument("--export-group-roster", action="store_true",
                        help="Count full-schedule rows per --group-by key for --expected-groups")
    args = parser.parse_args()
    if args.export_group_roster:
        for name, value in vars(args).items():
            if name not in {"csv_file", "group_by", "export_group_roster", "strict_width"} and value != parser.get_default(name):
                parser.error("--export-group-roster takes only the CSV, --group-by columns and optional --strict-width")
        try:
            with open(args.csv_file, encoding="utf-8-sig", newline="") as source:
                print(json.dumps(export_group_roster(source, args.group_by, strict_width=args.strict_width), separators=(",", ":")))
        except (OSError, ValueError, csv.Error) as error:
            sys.exit(str(error))
        sys.exit(0)
    if args.percent is None:
        parser.error("the following arguments are required: --percent")
    if args.group_targets_only and args.min_passing_groups is None:
        parser.error("--group-targets-only requires --min-passing-groups")
    if args.group_targets_only and args.decision_rows:
        parser.error("--decision-rows requests row details omitted by --group-targets-only")
    if args.group_target_plan and args.min_passing_groups is None:
        parser.error("--group-target-plan requires --min-passing-groups")
    if args.min_passing_groups is not None:
        if args.min_passing_groups < 0 or not args.group_by:
            parser.error("--min-passing-groups requires a nonnegative count and --group-by")
        if args.plan_followup or args.worker_batch is not None:
            parser.error("--min-passing-groups requires the grouped audit output")
    if args.worker_batch is not None and (args.plan_followup or args.decision_rows):
        parser.error("--worker-batch selects its own output and cannot be combined with --plan-followup or --decision-rows")
    if args.batch_cap is not None and (not args.plan_followup or args.batch_cap < 1):
        parser.error("--batch-cap requires --plan-followup and a positive row count")
    if not args.at_least and not args.at_most:
        parser.error("Supply --at-least or --at-most")
    try:
        roster = None
        if args.expected_groups is not None:
            with open(args.expected_groups, encoding="utf-8-sig") as roster_file:
                roster = json.load(roster_file)
            if roster is None:
                raise ValueError("Expected a grouped roster array")
        entries = None
        if args.field_replies is not None:
            if args.review_id is None:
                parser.error("--field-replies requires --review-id")
            with open(args.field_replies, encoding="utf-8-sig") as reply_file:
                entries = json.load(reply_file)
            if entries is None:
                raise ValueError("Expected a JSON array of field replies")
        with open(args.csv_file, encoding="utf-8-sig", newline="") as source:
            result = audit(source, args.at_least, args.percent, args.group_by,
                           at_most=args.at_most, expected_rows=args.expected_rows, expected_groups=roster,
                           error_columns=args.error_column, review_id=args.review_id, field_replies=entries, bind_review=args.bind_review,
                           decision_rows=args.decision_rows, worker_batch=args.worker_batch, signed_zero=args.signed_zero,
                           strict_width=args.strict_width)
        if args.min_passing_groups is not None:
            result["groupTargets"] = passing_group_targets(
                result, args.min_passing_groups, len(args.group_by), include_plan=args.group_target_plan)
        if args.group_targets_only:
            result = {key: result[key] for key in ("groupTargets", "reviewSha256") if key in result}
        if args.plan_followup:
            result = followup_plan(result, args.batch_cap)
        print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
    except (OSError, ValueError, csv.Error) as error:
        sys.exit(str(error))
