"""Survey duplicate testcase identities within individual pinned public XML fixtures."""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile


def survey(archive, digest, prefix):
    if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        raise ValueError(f"unexpected archive digest for {archive}")
    counts = Counter()
    conflicts = []
    with ZipFile(archive) as source:
        for entry in sorted(source.namelist()):
            path = entry.partition("/")[2]
            if not path.startswith(prefix) or not path.endswith(".xml"):
                continue
            counts["xml_files"] += 1
            try:
                root = ElementTree.fromstring(source.read(entry))
            except ElementTree.ParseError:
                counts["unparseable"] += 1
                continue
            if root.tag not in {"testsuite", "testsuites"}:
                continue
            counts["report_roots"] += 1
            states = defaultdict(list)
            for suite in root.iter("testsuite"):
                for case in suite.findall("testcase"):
                    if not case.get("name"):
                        continue
                    outcome = sorted({child.tag for child in case if child.tag in {"failure", "error", "skipped"}})
                    key = (case.get("classname"), case.get("name"))
                    states[key].append("+".join(outcome) or "pass")
            counts["named_cases"] += sum(map(len, states.values()))
            repeated = [key for key, values in states.items() if len(values) > 1]
            counts["reports_with_duplicates"] += bool(repeated)
            counts["repeated_keys"] += len(repeated)
            mixed = [key for key in repeated if len(set(states[key])) > 1]
            counts["mixed_keys"] += len(mixed)
            if mixed:
                conflicts.append({"path": path, "example": mixed[0], "outcomes": states[mixed[0]]})
    return {"counts": counts, "mixed_reports": conflicts}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("junitparser_zip", type=Path)
    parser.add_argument("xunit_plugin_zip", type=Path)
    args = parser.parse_args()
    print(json.dumps({
        "junitparser": survey(args.junitparser_zip, "c31e7c9e3f3bc185cb4f90edd0fa110068bcf65c786f1f623865982776422205", "tests/data/"),
        "xunit_plugin": survey(args.xunit_plugin_zip, "d346082a58cde5561c06ad23011661b59cf2cc4857e9ed14bf63f72b50f0d8f3", "src/test/resources/"),
    }, indent=2))
