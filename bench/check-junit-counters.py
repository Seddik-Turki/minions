"""Compare declared leaf-suite counters with direct case and diagnostic counts."""
import argparse
import json
from xml.etree import ElementTree


def compare(root):
    namespace, _, name = root.tag.rpartition("}")
    if name not in {"testsuite", "testsuites"}:
        raise ValueError("expected JUnit testsuite or testsuites")
    prefix = namespace + "}" if namespace else ""
    suite_tag = prefix + "testsuite"
    suites = [root] if name == "testsuite" else list(reversed(root.findall(suite_tag)))
    compared = 0
    differences = []
    suite_index = 0
    while suites:
        suite = suites.pop()
        suite_index += 1
        children = suite.findall(suite_tag)
        if children:
            suites.extend(reversed(children))
            continue
        cases = suite.findall(prefix + "testcase")
        for field, kind in [("failures", "failure"), ("errors", "error")]:
            value = (suite.get(field) or "").strip()
            if not value.isascii() or not value.isdecimal():
                continue
            compared += 1
            counts = [len(case.findall(prefix + kind)) for case in cases]
            affected = sum(count > 0 for count in counts)
            if int(value) != affected:
                differences.append({"suiteIndex": suite_index, "suite": suite.get("name"),
                                    "field": field, "declared": int(value),
                                    "affectedCases": affected, "diagnostics": sum(counts)})
    return {"comparedFields": compared, "differences": differences}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report")
    args = parser.parse_args()
    try:
        print(json.dumps(compare(ElementTree.parse(args.report).getroot()), indent=2))
    except (OSError, ElementTree.ParseError, ValueError) as error:
        parser.error(str(error))
