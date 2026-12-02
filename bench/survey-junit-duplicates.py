"""Survey duplicate testcase identities within individual pinned public XML fixtures."""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile


def survey(archive, digest, prefix, selected=None):
    if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        raise ValueError(f"unexpected archive digest for {archive}")
    counts = Counter()
    conflicts = []
    failure_bytes = Counter()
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
            if root.tag not in {"testsuite", "testsuites"}:
                continue
            counts["report_roots"] += 1
            states = defaultdict(list)
            failures = []
            for suite_index, suite in enumerate(root.iter("testsuite"), 1):
                for case_index, case in enumerate(suite.findall("testcase"), 1):
                    for child in case:
                        if child.tag in {"failure", "error"}:
                            failures.append({"suiteIndex": suite_index, "caseIndex": case_index,
                                             "suite": suite.get("name"), "case": case.attrib,
                                             "kind": child.tag, "attributes": child.attrib,
                                             "text": "".join(child.itertext())})
                    if not case.get("name"):
                        continue
                    outcome = sorted({child.tag for child in case if child.tag in {"failure", "error", "skipped"}})
                    key = (case.get("classname"), case.get("name"))
                    states[key].append("+".join(outcome) or "pass")
            if selected is not None:
                selected_report = {"path": path, "diagnostics": failures}
            if failures:
                projection = "".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n"
                                     for row in failures).encode("utf8")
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
    return {"counts": counts, "mixed_reports": conflicts, "failureProjection": failure_bytes}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("junitparser_zip", type=Path)
    parser.add_argument("xunit_plugin_zip", type=Path)
    parser.add_argument("--failure-rows", metavar="PATH", help="emit failure and error rows for one archive-relative report")
    args = parser.parse_args()
    result = {
        "junitparser": survey(args.junitparser_zip, "c31e7c9e3f3bc185cb4f90edd0fa110068bcf65c786f1f623865982776422205", "tests/data/", args.failure_rows),
        "xunit_plugin": survey(args.xunit_plugin_zip, "d346082a58cde5561c06ad23011661b59cf2cc4857e9ed14bf63f72b50f0d8f3", "src/test/resources/", args.failure_rows),
    }
    if args.failure_rows is not None:
        matches = [report for report in result.values() if report is not None]
        if len(matches) != 1:
            parser.error("expected one matching JUnit report")
        for row in matches[0]["diagnostics"]:
            print(json.dumps(row, ensure_ascii=False, separators=(",", ":")))
    else:
        print(json.dumps(result, indent=2))
