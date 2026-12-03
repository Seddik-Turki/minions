"""Find slowest timed JUnit testcases or replay the pinned public fixture study."""
import argparse
from collections import Counter
from decimal import Decimal, InvalidOperation
import hashlib
import json
import re
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


# Accept ordinary ASCII decimal seconds, including scientific notation and signed zero.
SECONDS = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")


def slowest(root):
    if root.tag not in {"testsuite", "testsuites"}:
        raise ValueError("expected an unqualified JUnit testsuite or testsuites root")
    suites = [root] if root.tag == "testsuite" else list(reversed(root.findall("testsuite")))
    timed = missing = invalid = 0
    maximum = None
    winners = []
    suite_index = 0
    while suites:
        suite = suites.pop()
        suite_index += 1
        suites.extend(reversed(suite.findall("testsuite")))
        for case_index, case in enumerate(suite.findall("testcase"), 1):
            value = case.get("time")
            if value is None:
                missing += 1
                continue
            try:
                token = value.strip(" \t\r\n")
                duration = Decimal(token) if SECONDS.fullmatch(token) else None
            except InvalidOperation:
                duration = None
            if duration is None or not duration.is_finite() or duration < 0:
                invalid += 1
                continue
            timed += 1
            if maximum is None or duration > maximum:
                maximum = duration
                winners.clear()
            if duration == maximum:
                winners.append({"suiteIndex": suite_index, "caseIndex": case_index,
                                "suite": suite.get("name"), "classname": case.get("classname"),
                                "name": case.get("name"), "time": value})
    total = sum(element.tag.rpartition("}")[2] == "testcase" for element in root.iter())
    if total == 0:
        ranking = "no_cases"
    elif timed < total:
        ranking = "unknown"
    elif len(winners) == 1:
        ranking = "unique"
    else:
        ranking = "tied"
    return {"overallRanking": ranking, "outsideSuiteLayout": total - timed - missing - invalid,
            "timed": timed, "missing": missing, "invalid": invalid, "slowest": winners}


def encoded(result):
    return (json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf8")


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
            size = len(encoded(result))
            counts["xml_bytes"] += len(raw)
            counts["result_bytes"] += size
            counts["smaller_reports"] += size < len(raw)
    return dict(sorted(counts.items()))


if __name__ == "__main__":
    import sys
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives", type=Path, nargs="*", metavar="ZIP")
    parser.add_argument("--report", type=Path, help="rank direct testcase children of unqualified JUnit suites")
    args = parser.parse_args()
    if args.report is not None and not args.archives:
        try:
            result = slowest(ET.parse(args.report).getroot())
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
