"""Find slowest timed JUnit testcases or replay the pinned public fixture study."""
import argparse
from collections import Counter, defaultdict
from decimal import Decimal, InvalidOperation, MAX_EMAX, MIN_EMIN, localcontext
from fractions import Fraction
import hashlib
import json
import re
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


# Accept ordinary ASCII decimal seconds, including scientific notation and signed zero.
SECONDS = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")


def seconds(value):
    token = value.strip(" \t\r\n")
    if SECONDS.fullmatch(token):
        try:
            duration = Decimal(token)
        except InvalidOperation:
            return None
        if duration.is_finite() and duration >= 0:
            return duration
    return None


def suites_in_order(root):
    if root.tag not in {"testsuite", "testsuites"}:
        raise ValueError("expected an unqualified JUnit testsuite or testsuites root")
    suites = [root] if root.tag == "testsuite" else list(reversed(root.findall("testsuite")))
    while suites:
        suite = suites.pop()
        suites.extend(reversed(suite.findall("testsuite")))
        yield suite


def slowest(root, exclude_skipped=False, summary=False):
    timed = missing = invalid = excluded = 0
    maximum = None
    winners = []
    winner_count = 0
    for suite_index, suite in enumerate(suites_in_order(root), 1):
        for case_index, case in enumerate(suite.findall("testcase"), 1):
            if exclude_skipped and case.find("skipped") is not None:
                excluded += 1
                continue
            value = case.get("time")
            if value is None:
                missing += 1
                continue
            duration = seconds(value)
            if duration is None:
                invalid += 1
                continue
            timed += 1
            if maximum is None or duration > maximum:
                maximum = duration
                winners.clear()
                winner_count = 0
            if duration == maximum:
                winner_count += 1
                if summary:
                    continue
                winners.append({"suiteIndex": suite_index, "caseIndex": case_index,
                                "suite": suite.get("name"), "classname": case.get("classname"),
                                "name": case.get("name"), "time": value})
    total = sum(element.tag.rpartition("}")[2] == "testcase" for element in root.iter())
    total -= excluded
    if total == 0:
        ranking = "no_cases"
    elif timed < total:
        ranking = "unknown"
    elif winner_count == 1:
        ranking = "unique"
    else:
        ranking = "tied"
    result = {"overallRanking": ranking, "outsideSuiteLayout": total - timed - missing - invalid,
            "timed": timed, "missing": missing, "invalid": invalid}
    if summary:
        result.update(timedMaximum=str(maximum) if maximum is not None else None, casesAtMaximum=winner_count)
    else:
        result["slowest"] = winners
    if exclude_skipped:
        result["excludedSkipped"] = excluded
    return result


def first_failure_rank(root, exclude_skipped=False, bound_missing=False):
    report = slowest(root, exclude_skipped=exclude_skipped, summary=True)
    ranking = report.pop("overallRanking")
    del report["timedMaximum"], report["casesAtMaximum"]
    report.update(status=ranking, earliestRank=None, latestRank=None)
    if ranking == "no_cases" or report["outsideSuiteLayout"] or report["invalid"]:
        return report
    if report["missing"] and not bound_missing:
        return report

    passing_times = []
    slowest_failure = None
    missing_failures = missing_passes = 0
    for suite in suites_in_order(root):
        for case in suite.findall("testcase"):
            if exclude_skipped and case.find("skipped") is not None:
                continue
            failed = case.find("failure") is not None or case.find("error") is not None
            if case.get("time") is None:
                if failed:
                    missing_failures += 1
                else:
                    missing_passes += 1
                continue
            duration = seconds(case.get("time"))
            if not failed:
                passing_times.append(duration)
            elif slowest_failure is None or slowest_failure < duration:
                slowest_failure = duration
    if slowest_failure is None and not missing_failures:
        report["status"] = "no_failure"
    else:
        # An untimed failure can rank first. For the opposite extreme, assign
        # untimed failures zero and place every untimed non-failure ahead.
        floor = slowest_failure if slowest_failure is not None else Decimal(0)
        report.update(status="bounded" if report["missing"] else "complete",
                      earliestRank=1 if missing_failures else 1 + sum(t > floor for t in passing_times),
                      latestRank=1 + missing_passes + sum(t >= floor for t in passing_times))
    return report


def half_time_cases(root, exclude_skipped=False):
    coverage = slowest(root, exclude_skipped=exclude_skipped, summary=True)
    report = {k: coverage[k] for k in ("timed", "missing", "invalid", "outsideSuiteLayout")}
    if exclude_skipped:
        report["excludedSkipped"] = coverage["excludedSkipped"]
    report.update(status=coverage["overallRanking"], minimumCases=None, cases=[])
    if report["status"] in {"unknown", "no_cases"}:
        return report

    timed = []
    for suite_index, suite in enumerate(suites_in_order(root), 1):
        for case_index, case in enumerate(suite.findall("testcase"), 1):
            if exclude_skipped and case.find("skipped") is not None:
                continue
            duration = Fraction(seconds(case.get("time")))
            timed.append((duration, suite_index, case_index, case))
    total = sum(row[0] for row in timed)
    if total == 0:
        report.update(status="zero_total", minimumCases=0)
        return report

    subtotal = 0
    cutoff = None
    for duration, suite_index, case_index, case in sorted(timed, key=lambda row: row[0], reverse=True):
        if cutoff is not None and duration < cutoff:
            break
        report["cases"].append({"suiteIndex": suite_index, "caseIndex": case_index,
                                "name": case.get("name"), "time": case.get("time")})
        subtotal += duration
        if cutoff is None and 2 * subtotal >= total:
            cutoff = duration
            report["minimumCases"] = len(report["cases"])
    report["status"] = "complete"
    return report


def cumulative_leaders(root, group_by, exclude_skipped=False):
    coverage = slowest(root, exclude_skipped=exclude_skipped, summary=True)
    result = {field: coverage[field] for field in ("timed", "missing", "invalid", "outsideSuiteLayout")}
    if exclude_skipped:
        result["excludedSkipped"] = coverage["excludedSkipped"]
    result.update(groupBy=group_by, missingLabels=0, overallRanking="unknown", maximumSeconds=None, leaders=[])
    if coverage["overallRanking"] == "no_cases":
        result["overallRanking"] = "no_cases"
        return result

    groups = defaultdict(list)
    for suite_index, suite in enumerate(suites_in_order(root), 1):
        for case in suite.findall("testcase"):
            if exclude_skipped and case.find("skipped") is not None:
                continue
            if group_by == "suite-index":
                key = (suite_index,)
            elif group_by == "suite":
                key = (suite.get("name"),)
            elif group_by == "class":
                key = (case.get("classname"),)
            else:
                key = (case.get("classname"), case.get("name"))
            if group_by != "suite-index" and not all(value and value.strip() for value in key):
                result["missingLabels"] += 1
            elif coverage["overallRanking"] != "unknown":
                groups[key].append(seconds(case.get("time")))
    if result["missingLabels"] or coverage["overallRanking"] == "unknown":
        return result

    totals = {}
    with localcontext() as context:
        context.Emax, context.Emin = MAX_EMAX, MIN_EMIN
        for key, values in groups.items():
            nonzero = [v for v in values if v]
            if not nonzero:
                totals[key] = Decimal(0)
                continue
            # Include every input decimal place plus enough digits for carries across all terms.
            context.prec = (max(v.adjusted() for v in nonzero) - min(v.as_tuple().exponent for v in nonzero)
                            + 1 + len(str(len(nonzero))))
            totals[key] = sum(nonzero[1:], nonzero[0])
    maximum = max(totals.values())
    winners = sorted(key for key in totals if totals[key] == maximum)
    if group_by == "suite-index":
        suites = list(suites_in_order(root))
        parents = {child: parent for parent, suite in enumerate(suites, 1) for child in suite.findall("testsuite")}
        leaders = []
        for key in winners:
            index = key[0]
            suite = suites[index - 1]
            parent = parents.get(suite)
            leaders.append({"suiteIndex": index, "suite": suite.get("name"), "parentSuiteIndex": parent,
                            "parentSuite": suites[parent - 1].get("name") if parent else None,
                            "cases": len(groups[key])})
    else:
        leaders = [{"label": key, "cases": len(groups[key])} for key in winners]
    result.update(overallRanking="unique" if len(winners) == 1 else "tied", maximumSeconds=str(maximum),
                  leaders=leaders)
    return result


def encoded(result):
    return (json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf8")


def displayed_interval(value):
    center = Fraction(value)
    half_unit = Fraction(10) ** value.as_tuple().exponent / 2
    return max(0, center - half_unit), center + half_unit


def count_leaf_suite_totals(root, counts, rounding_bounds=False):
    if root.tag not in {"testsuite", "testsuites"}:
        raise ValueError("expected an unqualified JUnit testsuite or testsuites root")
    for suite in root.iter("testsuite"):
        cases = suite.findall("testcase")
        if not cases or suite.find("testsuite") is not None:
            continue
        reported = seconds(suite.get("time", ""))
        durations = [seconds(case.get("time", "")) for case in cases]
        if reported is not None and any(value is not None and value > reported for value in durations):
            counts["suite_below_individual_case"] += 1
        if reported is None:
            counts["suite_total_incomplete"] += 1
            counts["suite_time_unavailable"] += 1
            continue
        total = sum(Fraction(value) for value in durations if value is not None)
        if None in durations:
            counts["suite_total_incomplete"] += 1
            if total > reported:
                counts["partial_case_sum_already_exceeds_suite"] += 1
            else:
                counts["partial_case_sum_inconclusive"] += 1
            continue
        if total == reported:
            counts["suite_total_equal"] += 1
        elif total < reported:
            counts["suite_total_above_case_sum"] += 1
        else:
            counts["suite_total_below_case_sum"] += 1
        if rounding_bounds and total != reported:
            suite_low, suite_high = displayed_interval(reported)
            case_bounds = [displayed_interval(value) for value in durations]
            left = max(suite_low, sum(low for low, _ in case_bounds))
            right = min(suite_high, sum(high for _, high in case_bounds))
            if left > right:
                counts["rounding_disjoint"] += 1
            elif left == right:
                counts["rounding_touch"] += 1
            else:
                counts["rounding_overlap"] += 1


def failure_times(root):
    """Count recorded durations on direct failure/error testcase occurrences."""
    if root.tag not in {"testsuite", "testsuites"}:
        raise ValueError("expected an unqualified JUnit testsuite or testsuites root")
    counts = dict.fromkeys(("positive", "zero", "missing", "invalid"), 0)
    for suite in root.iter("testsuite"):
        for case in suite.findall("testcase"):
            if case.find("failure") is None and case.find("error") is None:
                continue
            raw_time = case.get("time")
            duration = seconds(raw_time or "")
            if raw_time is None:
                coverage = "missing"
            elif duration is None:
                coverage = "invalid"
            else:
                coverage = "zero" if duration == 0 else "positive"
            counts[coverage] += 1
    return counts


def survey(path, prefix, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"unexpected archive digest for {path}")
    counts = Counter()
    with ZipFile(path) as archive:
        for name in archive.namelist():
            if prefix not in name or not name.endswith(".xml"):
                continue
            raw = archive.read(name)
            try:
                root = ET.fromstring(raw)
            except ET.ParseError:
                continue
            if root.tag not in {"testsuite", "testsuites"}:
                continue
            count_leaf_suite_totals(root, counts)
            result = slowest(root)
            if result["overallRanking"] == "no_cases":
                continue
            counts["reports"] += 1
            counts["overall_" + result["overallRanking"]] += 1
            for field in ("timed", "missing", "invalid"):
                counts[field] += result[field]
            if not result["timed"]:
                counts["no_times"] += 1
            elif result["missing"] or result["invalid"]:
                counts["partial"] += 1
            if len(result["slowest"]) > 1:
                counts["tied_maximum"] += 1
            for coverage, count in failure_times(root).items():
                if count:
                    counts["failure_case_time_" + coverage] += count
            skipped_times = [seconds(case.get("time", "")) for suite in root.iter("testsuite")
                             for case in suite.findall("testcase") if case.find("skipped") is not None]
            counts["skipped_cases"] += len(skipped_times)
            counts["skipped_positive_time"] += sum(value is not None and value > 0 for value in skipped_times)
            if result["overallRanking"] in {"unique", "tied"}:
                maximum = seconds(result["slowest"][0]["time"])
                if maximum in skipped_times:
                    counts["complete_reports_with_skipped_maximum"] += 1
                    filtered = slowest(root, exclude_skipped=True)
                    if filtered["overallRanking"] == "no_cases":
                        counts["skip_filter_no_remaining_cases"] += 1
                    elif seconds(filtered["slowest"][0]["time"]) == maximum:
                        counts["skip_filter_same_maximum"] += 1
                    else:
                        counts["skip_filter_lower_maximum"] += 1
            size = len(encoded(result))
            summary = slowest(root, summary=True)
            for field in ("overallRanking", "outsideSuiteLayout", "timed", "missing", "invalid"):
                assert summary[field] == result[field], (name, field)
            winners = result["slowest"]
            assert summary["casesAtMaximum"] == len(winners), name
            maximum = str(seconds(winners[0]["time"])) if winners else None
            assert summary["timedMaximum"] == maximum, name
            summary_size = len(encoded(summary))
            counts["summary_bytes"] += summary_size
            counts["summary_smaller_than_full"] += summary_size < size
            counts["xml_bytes"] += len(raw)
            counts["result_bytes"] += size
            counts["smaller_reports"] += size < len(raw)
    return dict(sorted(counts.items()))


if __name__ == "__main__":
    import sys
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives", type=Path, nargs="*", metavar="ZIP")
    parser.add_argument("--report", type=Path, help="rank direct testcase children of unqualified JUnit suites")
    parser.add_argument("--exclude-skipped", action="store_true", help="omit cases with a direct skipped element from the report ranking")
    parser.add_argument("--summary", action="store_true", help="report the maximum recorded seconds and tie count without case rows")
    parser.add_argument("--failure-times", action="store_true",
                        help="count positive, zero, missing and invalid times on cases with direct failure/error elements")
    parser.add_argument("--rounding-bounds", action="store_true",
                        help="with --suite-totals, classify fully timed discrepancies using half a unit of the last displayed digit")
    parser.add_argument("--suite-totals", action="store_true",
                        help="compare leaf suite times with direct case sums and individual case durations")
    parser.add_argument("--cumulative-by", choices=("suite", "suite-index", "class", "test"),
                        help="rank sums of recorded case seconds by suite name, suite occurrence, classname, or classname and test name")
    parser.add_argument("--half-time-cases", action="store_true",
                        help="list the longest cases covering half the summed case time, including cutoff ties")
    parser.add_argument("--first-failure-rank", action="store_true",
                        help="bound the first failure/error rank when cases are ordered by decreasing duration")
    parser.add_argument("--bound-missing-times", action="store_true",
                        help="bound first-failure ranks over all nonnegative completions of absent time attributes")
    args = parser.parse_args()
    if args.bound_missing_times and not args.first_failure_rank:
        parser.error("--bound-missing-times requires --first-failure-rank")
    if args.first_failure_rank and (args.report is None or args.half_time_cases or args.cumulative_by
                                    or args.summary or args.failure_times or args.suite_totals):
        parser.error("--first-failure-rank requires --report and cannot be combined with another projection")
    if args.rounding_bounds and not args.suite_totals:
        parser.error("--rounding-bounds requires --suite-totals")
    if args.half_time_cases and (args.report is None or args.cumulative_by or args.summary or args.failure_times or args.suite_totals):
        parser.error("--half-time-cases requires --report and cannot be combined with another projection")
    if args.cumulative_by and (args.report is None or args.summary or args.failure_times or args.suite_totals):
        parser.error("--cumulative-by requires --report and cannot be combined with another projection")
    if args.suite_totals and (args.report is None or args.summary or args.exclude_skipped or args.failure_times):
        parser.error("--suite-totals requires --report and cannot be combined with other projections")
    if args.failure_times and (args.report is None or args.summary or args.exclude_skipped):
        parser.error("--failure-times requires --report and cannot be combined with ranking options")
    if args.summary and args.report is None:
        parser.error("--summary requires --report")
    if args.exclude_skipped and args.report is None:
        parser.error("--exclude-skipped requires --report")
    if args.report is not None and not args.archives:
        try:
            root = ET.parse(args.report).getroot()
            if args.first_failure_rank:
                result = first_failure_rank(root, args.exclude_skipped, args.bound_missing_times)
            elif args.half_time_cases:
                result = half_time_cases(root, args.exclude_skipped)
            elif args.cumulative_by:
                result = cumulative_leaders(root, args.cumulative_by, args.exclude_skipped)
            elif args.suite_totals:
                result = Counter()
                count_leaf_suite_totals(root, result, args.rounding_bounds)
            else:
                result = failure_times(root) if args.failure_times else slowest(root, args.exclude_skipped, args.summary)
        except (OSError, ValueError, ET.ParseError) as error:
            parser.exit(2, f"{parser.prog}: {error}\n")
        sys.stdout.buffer.write(encoded(result))
    elif args.report is None and len(args.archives) == 2:
        print("junitparser", survey(args.archives[0], "/tests/data/",
              "c31e7c9e3f3bc185cb4f90edd0fa110068bcf65c786f1f623865982776422205"))
        print("xunit-plugin", survey(args.archives[1], "/src/test/resources/",
              "d346082a58cde5561c06ad23011661b59cf2cc4857e9ed14bf63f72b50f0d8f3"))
    else:
        parser.error("supply --report FILE or both pinned archives (junitparser then xunit-plugin)")
