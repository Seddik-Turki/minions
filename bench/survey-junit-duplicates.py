"""Survey duplicate testcase identities within individual pinned public XML fixtures."""
import argparse
from collections import Counter, defaultdict
import hashlib
from itertools import groupby
import json
import re
import runpy
import sys
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile


# Check uses a testsuites root for its own suite/test format.
CHECK_ROOT = "{http://check.sourceforge.net/ns}testsuites"


class IncompleteCoverage(ValueError):
    """Some testcase records or requested diagnostics could not be projected."""


def failure_rows(root, include_retries=False, *, skipped_only=False, warn_unvisited=False, require_complete=False):
    if root.tag == CHECK_ROOT:
        raise ValueError("Check XML input requires conversion to JUnit before diagnostic projection")
    namespace, _, local_name = root.tag.rpartition("}")
    if local_name not in {"testsuite", "testsuites"}:
        raise ValueError("expected a JUnit testsuite or testsuites root")
    prefix = namespace + "}" if namespace else ""
    kinds = {"skipped"} if skipped_only else {"failure", "error"}
    if include_retries:
        kinds.update({"flakyFailure", "flakyError", "rerunFailure", "rerunError"})
    tags = {prefix + kind for kind in kinds}
    suites = [root] if local_name == "testsuite" else list(reversed(root.findall(prefix + "testsuite")))
    check_coverage = warn_unvisited or require_complete
    foreign_diagnostics = 0
    visited_cases = 0
    suite_index = 0
    while suites:
        suite = suites.pop()
        suite_index += 1
        suites.extend(reversed(suite.findall(prefix + "testsuite")))
        for case_index, case in enumerate(suite.findall(prefix + "testcase"), 1):
            visited_cases += 1
            for child in case:
                if check_coverage and child.tag not in tags and child.tag.rpartition("}")[2] in kinds:
                    foreign_diagnostics += 1
                if child.tag in tags:
                    row = {"suiteIndex": suite_index, "caseIndex": case_index,
                           "suite": suite.get("name"), "case": case.attrib,
                           "kind": child.tag.removeprefix(prefix), "attributes": child.attrib,
                           "text": child.text or ""}
                    if len(child):
                        if not row["text"].strip():
                            row["text"] = ""
                        row["parts"] = []
                        for part in child:
                            entry = {"kind": part.tag.rpartition("}")[2], "text": "".join(part.itertext())}
                            if part.tail and part.tail.strip():
                                entry["tail"] = part.tail
                            row["parts"].append(entry)
                    yield row

    if check_coverage:
        warnings = []
        if foreign_diagnostics:
            warnings.append(f"Partial projection: {foreign_diagnostics} direct diagnostic element(s) used a different "
                  "XML namespace from the suite. Inspect the source report.")
        # A testcase's diagnostic payload can itself contain XML. Count only outer testcase elements.
        total = 0
        pending = [root]
        while pending:
            element = pending.pop()
            if element.tag.rpartition("}")[2] == "testcase":
                total += 1
            else:
                pending.extend(element)
        if visited_cases < total:
            warnings.append(f"Partial projection: visited {visited_cases} of {total} testcase elements. "
                  "Check suite nesting and XML namespaces before interpreting the result.")
        if warnings and require_complete:
            raise IncompleteCoverage(" ".join(warnings))
        for warning in warnings:
            print(warning, file=sys.stderr)


def case_index(rows):
    for (suite, case), entries in groupby(rows, key=lambda row: (row["suiteIndex"], row["caseIndex"])):
        first = next(entries)
        kinds = Counter([first["kind"]])
        kinds.update(row["kind"] for row in entries)
        yield {"suiteIndex": suite, "caseIndex": case, "suite": first["suite"],
               "classname": first["case"].get("classname"), "name": first["case"].get("name"), "kinds": kinds}


def json_line(row):
    return (json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf8")


def diagnostic_body(row):
    return {key: row[key] for key in ("kind", "attributes", "text", "parts") if key in row}


def body_sha256(body):
    canonical = json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def shared_bodies(rows):
    bodies, occurrences, indexes = [], [], {}
    for row in rows:
        body = diagnostic_body(row)
        identity = json.dumps(body, sort_keys=True)
        if identity not in indexes:
            indexes[identity] = len(bodies)
            bodies.append(body)
        occurrence = {key: value for key, value in row.items() if key not in body}
        occurrences.append({**occurrence, "body": indexes[identity]})
    return {"bodies": bodies, "occurrences": occurrences}


def body_digests(rows):
    packet = shared_bodies(rows)
    counts = Counter(row["body"] for row in packet["occurrences"])
    for index, body in enumerate(packet["bodies"]):
        yield {"body": index, "sha256": body_sha256(body), "occurrences": counts[index]}


def compare_bodies(before_rows, after_rows, *, by_case=False):
    def inventory(rows):
        packet = shared_bodies(rows)
        counts = Counter(row["body"] for row in packet["occurrences"])
        labels = defaultdict(Counter)
        if by_case:
            for row in packet["occurrences"]:
                key = (row["suite"], row["case"].get("classname"), row["case"].get("name"))
                labels[row["body"]][key] += 1
        return {json.dumps(body, sort_keys=True): (index, counts[index], labels.get(index, {}))
                for index, body in enumerate(packet["bodies"])}

    before, after = inventory(before_rows), inventory(after_rows)
    changes, case_changes = [], []
    for key in dict.fromkeys((*before, *after)):
        old_index, old_count, old_labels = before.get(key, (None, 0, {}))
        new_index, new_count, new_labels = after.get(key, (None, 0, {}))
        if old_count != new_count:
            changes.append({"beforeBody": old_index, "beforeCount": old_count,
                            "afterBody": new_index, "afterCount": new_count})
        for label in dict.fromkeys((*old_labels, *new_labels)):
            left, right = old_labels.get(label, 0), new_labels.get(label, 0)
            if left != right:
                suite, classname, name = label
                case_changes.append({"suite": suite, "classname": classname, "name": name,
                                     "beforeBody": old_index, "beforeCount": left,
                                     "afterBody": new_index, "afterCount": right})
    report = {"beforeDistinct": len(before), "afterDistinct": len(after), "changes": changes}
    if by_case:
        report["caseChanges"] = case_changes
    return report


def ambiguous_messages(rows):
    packet = shared_bodies(rows)
    counts = Counter(row["body"] for row in packet["occurrences"])
    first = {}
    for row in packet["occurrences"]:
        first.setdefault(row["body"], (row["suiteIndex"], row["caseIndex"]))
    groups = defaultdict(list)
    for index, body in enumerate(packet["bodies"]):
        key = (body["kind"], body["attributes"].get("message"))
        suite, case = first[index]
        groups[key].append({"body": index, "occurrences": counts[index],
                            "suiteIndex": suite, "caseIndex": case})
    for (kind, message), variants in groups.items():
        if len(variants) > 1:
            yield {"kind": kind, "message": message, "variants": variants}


def emit_rows(rows, args):
    if args.body is not None:
        bodies = shared_bodies(rows)["bodies"]
        if not 0 <= args.body < len(bodies):
            raise ValueError(f"body index {args.body} outside selection with {len(bodies)} distinct bodies")
        sys.stdout.buffer.write(json_line(bodies[args.body]))
        return
    if args.diagnostic_index:
        for (suite, case), entries in groupby(rows, key=lambda row: (row["suiteIndex"], row["caseIndex"])):
            for ordinal, row in enumerate(entries, 1):
                sys.stdout.buffer.write(json_line({"suiteIndex": suite, "caseIndex": case, "diagnostic": ordinal,
                                                   "kind": row["kind"], "sha256": body_sha256(diagnostic_body(row))}))
        return
    if args.body_digests:
        rows = body_digests(rows)
    if args.ambiguous_messages:
        rows = ambiguous_messages(rows)
    if args.smallest_bytes:
        rows = list(rows)
        flat = b"".join(map(json_line, rows))
        grouped = json_line(shared_bodies(rows))
        sys.stdout.buffer.write(grouped if len(grouped) < len(flat) else flat)
        return
    if args.shared_bodies:
        sys.stdout.buffer.write(json_line(shared_bodies(rows)))
        return
    if args.index:
        rows = case_index(rows)
    elif args.case is not None:
        rows = [row for row in rows if [row["suiteIndex"], row["caseIndex"]] == args.case]
        if not rows:
            raise ValueError("no matching diagnostic at the requested suite and case indexes")
        if args.diagnostic is not None:
            if args.diagnostic > len(rows):
                raise ValueError(f"diagnostic {args.diagnostic} outside case with {len(rows)} selected diagnostics")
            rows = [rows[args.diagnostic - 1]]
            if args.expect_body_sha256:
                actual = body_sha256(diagnostic_body(rows[0]))
                if actual != args.expect_body_sha256.lower():
                    raise ValueError(f"selected diagnostic body SHA-256 differs: got {actual}")
    for row in rows:
        sys.stdout.buffer.write(json_line(row))


def survey(archive, digest, prefix, selected=None, include_retries=False):
    if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        raise ValueError(f"unexpected archive digest for {archive}")
    counts = Counter()
    conflicts = []
    failure_bytes = Counter()
    diagnostic_fields = Counter()
    skip_fields = Counter()
    skip_projection = Counter()
    types_by_kind = defaultdict(Counter)
    compare_counters = runpy.run_path(str(Path(__file__).with_name("check-junit-counters.py")))["compare"] if selected is None else None
    suite_counters = {"comparedFields": 0, "reportsWithDifferences": 0, "failures": 0, "errors": 0,
                     "matchesDiagnosticCount": 0, "zeroDeclaredWithAffectedCases": 0,
                      "bothZeroLeafSuites": 0, "bothZeroLeafSuitesWithDiagnostics": 0}
    skip_counters = {"comparedFields": 0, "withoutNumericCounter": 0, "disagreements": 0, "unreportedWithSkippedCases": 0}
    selected_report = None
    with ZipFile(archive) as source:
        for entry in sorted(source.namelist()):
            path = entry.partition("/")[2]
            if not path.startswith(prefix) or not path.endswith(".xml"):
                continue
            if selected is not None and path != selected:
                continue
            counts["xml_files"] += 1
            try:
                raw = source.read(entry)
                root = ElementTree.fromstring(raw)
            except ElementTree.ParseError:
                counts["unparseable"] += 1
                continue
            namespace, _, root_name = root.tag.rpartition("}")
            if root.tag == CHECK_ROOT or root_name not in {"testsuite", "testsuites"}:
                continue
            tag_prefix = namespace + "}" if namespace else ""
            counts["report_roots"] += 1
            if compare_counters is not None:
                projected_size = 0
                for row in failure_rows(root, skipped_only=True):
                    projected_size += len(json_line(row))
                    fields = []
                    if row["attributes"].get("message", "").strip():
                        fields.append("message")
                    if row["text"].strip() or any(part["text"].strip() or part.get("tail", "").strip()
                                                   for part in row.get("parts", [])):
                        fields.append("body")
                    if row["attributes"].get("type", "").strip():
                        fields.append("type")
                    skip_fields["+".join(fields) or "none"] += 1
                if projected_size:
                    skip_projection["reports"] += 1
                    skip_projection["xmlBytes"] += len(raw)
                    skip_projection["projectedBytes"] += projected_size
                    skip_projection["smallerReports"] += projected_size < len(raw)
                    skip_projection["equalSizeReports"] += projected_size == len(raw)
                skipped = compare_counters(root, skips=True)
                for field in ("comparedFields", "withoutNumericCounter"):
                    skip_counters[field] += skipped[field]
                for difference in skipped["differences"]:
                    field = "unreportedWithSkippedCases" if difference["declared"] is None else "disagreements"
                    skip_counters[field] += 1
                comparison = compare_counters(root)
                for field in ("comparedFields", "bothZeroLeafSuites", "bothZeroLeafSuitesWithDiagnostics"):
                    suite_counters[field] += comparison[field]
                suite_counters["reportsWithDifferences"] += bool(comparison["differences"])
                for difference in comparison["differences"]:
                    suite_counters[difference["field"]] += 1
                    suite_counters["zeroDeclaredWithAffectedCases"] += difference["declared"] == 0
                    suite_counters["matchesDiagnosticCount"] += difference["declared"] == difference["diagnostics"]
            states = defaultdict(list)
            failures = list(failure_rows(root, include_retries, warn_unvisited=selected is not None))
            for suite in root.iter(tag_prefix + "testsuite"):
                for case in suite.findall(tag_prefix + "testcase"):
                    if not case.get("name"):
                        continue
                    outcome = [kind for kind in ("error", "failure", "skipped")
                               if case.find(tag_prefix + kind) is not None]
                    key = (case.get("classname"), case.get("name"))
                    states[key].append("+".join(outcome) or "pass")
            if selected is not None:
                selected_report = {"path": path, "diagnostics": failures}
            if failures:
                projection = b"".join(map(json_line, failures))
                index = list(case_index(failures))
                index_bytes = sum(len(json_line(row)) for row in index)
                case_bytes = Counter()
                for row in failures:
                    case_bytes[row["suiteIndex"], row["caseIndex"]] += len(json_line(row))
                selected_bytes = next(iter(case_bytes.values()))
                cheaper = sum(index_bytes + size < len(projection) for size in case_bytes.values())
                failure_bytes["cheaperCaseChoices"] += cheaper
                if cheaper == len(index):
                    failure_bytes["everyChoiceCheaperReports"] += 1
                elif cheaper:
                    failure_bytes["someChoicesCheaperReports"] += 1
                else:
                    failure_bytes["noChoiceCheaperReports"] += 1
                failure_bytes["cases"] += len(index)
                for row in failures:
                    body = row["text"] + "".join(part["text"] + part.get("tail", "") for part in row.get("parts", []))
                    failure_bytes["textBytes"] += len(body.encode("utf8"))
                    message = row["attributes"].get("message", "").strip()
                    body = body.strip()
                    if message and body:
                        category = "bothEqual" if message == body else "bothDiffer"
                    elif message:
                        category = "messageOnly"
                    elif body:
                        category = "bodyOnly"
                    else:
                        category = "neither"
                    diagnostic_fields[category] += 1
                    diagnostic_type = row["attributes"].get("type", "").strip()
                    types_by_kind[row["kind"]][diagnostic_type] += 1
                failure_bytes["indexBytes"] += index_bytes
                failure_bytes["indexPlusFirstBytes"] += index_bytes + selected_bytes
                failure_bytes["indexPlusFirstSmallerReports"] += index_bytes + selected_bytes < len(projection)
                failure_bytes["reports"] += 1
                failure_bytes["diagnostics"] += len(failures)
                failure_bytes["xmlBytes"] += len(raw)
                failure_bytes["projectedBytes"] += len(projection)
                failure_bytes["smallerReports"] += len(projection) < len(raw)
            counts["named_cases"] += sum(map(len, states.values()))
            repeated = [key for key, values in states.items() if len(values) > 1]
            counts["reports_with_duplicates"] += bool(repeated)
            counts["repeated_keys"] += len(repeated)
            mixed = [key for key in repeated if len(set(states[key])) > 1]
            counts["mixed_keys"] += len(mixed)
            if mixed:
                conflicts.append({"path": path, "example": mixed[0], "outcomes": states[mixed[0]]})
    if selected is not None:
        return selected_report
    return {"counts": counts, "mixed_reports": conflicts, "failureProjection": failure_bytes,
            "suiteCounters": suite_counters, "skipCounters": skip_counters, "diagnosticFields": diagnostic_fields,
            "diagnosticTypesByKind": types_by_kind, "skipFields": skip_fields, "skipProjection": skip_projection}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("junitparser_zip", type=Path, nargs="?")
    parser.add_argument("xunit_plugin_zip", type=Path, nargs="?")
    parser.add_argument("--report", type=Path, help="emit failure and error rows from a local JUnit XML file")
    parser.add_argument("--failure-rows", metavar="PATH", help="emit failure and error rows for one archive-relative report")
    parser.add_argument("--require-complete", action="store_true",
                        help="with --report, exit 3 before emitting rows for partial traversal; suite counters are unchecked")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--skipped-only", action="store_true", help="emit only skipped elements from a local report")
    selection.add_argument("--include-retries", action="store_true", help="also emit Surefire flaky and rerun diagnostics with their XML kinds")
    view = parser.add_mutually_exclusive_group()
    view.add_argument("--diagnostic-index", action="store_true",
                      help="list case coordinates, selected diagnostic ordinals, kinds and body digests")
    view.add_argument("--body-digests", action="store_true",
                      help="list each report-local body index, its projected content SHA-256 and occurrence count")
    view.add_argument("--ambiguous-messages", action="store_true",
                      help="list each kind/message pair with distinct bodies and the first case for each body")
    view.add_argument("--smallest-bytes", action="store_true", help="emit the smaller UTF-8 output of ordinary rows or shared bodies; ties use ordinary rows")
    view.add_argument("--shared-bodies", action="store_true", help="emit one JSON object with distinct diagnostic bodies and ordered occurrences")
    view.add_argument("--index", action="store_true", help="list case identities and diagnostic counts")
    view.add_argument("--compare-bodies", type=Path, metavar="AFTER_XML",
                      help="compare exact diagnostic occurrence counts with another local report")
    view.add_argument("--body", type=int, metavar="INDEX", help="read one zero-based diagnostic body from the same report and selection")
    view.add_argument("--case", type=int, nargs=2, metavar=("SUITE", "CASE"), help="emit only this indexed case's diagnostics")
    parser.add_argument("--by-case", action="store_true",
                        help="with --compare-bodies, also compare body counts per suite, classname and testcase name")
    parser.add_argument("--diagnostic", type=int, metavar="N",
                        help="with --case, emit its Nth selected diagnostic in XML order (one-based)")
    parser.add_argument("--expect-body-sha256", metavar="HEX",
                        help="with --diagnostic, verify the selected body against a saved --body-digests hash")
    parser.add_argument("--expect-report-sha256", metavar="HEX",
                        help="verify the original --report XML bytes before reading any diagnostic")
    parser.add_argument("--expect-after-sha256", metavar="HEX",
                        help="verify the --compare-bodies AFTER_XML bytes against the assigned digest")
    args = parser.parse_args()
    if args.expect_after_sha256 is not None:
        if args.compare_bodies is None or not re.fullmatch(r"[0-9a-fA-F]{64}", args.expect_after_sha256):
            parser.error("--expect-after-sha256 requires --compare-bodies and a 64-digit hexadecimal digest")
    if args.expect_report_sha256 is not None:
        if args.report is None or not re.fullmatch(r"[0-9a-fA-F]{64}", args.expect_report_sha256):
            parser.error("--expect-report-sha256 requires --report and a 64-digit hexadecimal digest")
    if args.expect_body_sha256 is not None:
        if args.diagnostic is None or not re.fullmatch(r"[0-9a-fA-F]{64}", args.expect_body_sha256):
            parser.error("--expect-body-sha256 requires --diagnostic and a 64-digit hexadecimal digest")
    if args.diagnostic is not None and (args.case is None or args.diagnostic < 1):
        parser.error("--diagnostic needs --case SUITE CASE and a positive one-based index")
    if args.by_case and args.compare_bodies is None:
        parser.error("--by-case requires --compare-bodies")
    if (args.index or args.case or args.shared_bodies or args.smallest_bytes or args.ambiguous_messages or args.diagnostic_index or args.body_digests or args.body is not None) and args.report is None and args.failure_rows is None:
        parser.error("--index, --diagnostic-index, --case, --body, --shared-bodies, --body-digests, --ambiguous-messages and --smallest-bytes need a local or archive report")
    if args.case and min(args.case) < 1:
        parser.error("suite and case indexes start at one")
    if args.compare_bodies is not None and args.report is None:
        parser.error("--compare-bodies requires --report BEFORE_XML")
    if args.require_complete and args.report is None:
        parser.error("--require-complete requires --report")
    if args.skipped_only and args.report is None:
        parser.error("--skipped-only requires --report")
    if args.include_retries and args.report is None and args.failure_rows is None:
        parser.error("--include-retries requires --report or --failure-rows")
    if args.report is not None:
        if args.junitparser_zip or args.xunit_plugin_zip or args.failure_rows is not None:
            parser.error("--report takes a local XML file and no archive arguments")
        try:
            def report_rows(path, expected=None):
                if expected is None:
                    root = ElementTree.parse(path).getroot()
                else:
                    raw = path.read_bytes()
                    actual = hashlib.sha256(raw).hexdigest()
                    if actual != expected.lower():
                        raise ValueError(f"{path}: report SHA-256 differs: got {actual}")
                    root = ElementTree.fromstring(raw)
                return failure_rows(root, args.include_retries,
                                    skipped_only=args.skipped_only, warn_unvisited=True,
                                    require_complete=args.require_complete)

            rows = report_rows(args.report, args.expect_report_sha256)
            if args.compare_bodies is not None:
                after_rows = report_rows(args.compare_bodies, args.expect_after_sha256)
                sys.stdout.buffer.write(json_line(compare_bodies(rows, after_rows, by_case=args.by_case)))
            else:
                emit_rows(list(rows) if args.require_complete else rows, args)
        except IncompleteCoverage as error:
            parser.exit(3, f"{error}\n")
        except (ElementTree.ParseError, OSError, ValueError) as error:
            parser.error(str(error))
        sys.exit(0)
    if args.junitparser_zip is None or args.xunit_plugin_zip is None:
        parser.error("supply both pinned archives or --report FILE")
    result = {
        "junitparser": survey(args.junitparser_zip, "c31e7c9e3f3bc185cb4f90edd0fa110068bcf65c786f1f623865982776422205", "tests/data/", args.failure_rows, args.include_retries),
        "xunit_plugin": survey(args.xunit_plugin_zip, "d346082a58cde5561c06ad23011661b59cf2cc4857e9ed14bf63f72b50f0d8f3", "src/test/resources/", args.failure_rows, args.include_retries),
    }
    if args.failure_rows is not None:
        matches = [report for report in result.values() if report is not None]
        if len(matches) != 1:
            parser.error("expected one matching JUnit report")
        try:
            emit_rows(matches[0]["diagnostics"], args)
        except ValueError as error:
            parser.error(str(error))
    else:
        print(json.dumps(result, indent=2))
