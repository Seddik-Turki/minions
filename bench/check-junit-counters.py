"""Compare declared leaf-suite counters with direct case and diagnostic counts."""
import argparse
import json
from xml.etree import ElementTree


def compare(root, skips=False):
    if root.tag == "{http://check.sourceforge.net/ns}testsuites":
        raise ValueError("Check XML input requires conversion to JUnit before counter comparison")
    namespace, _, name = root.tag.rpartition("}")
    if name not in {"testsuite", "testsuites"}:
        raise ValueError("expected JUnit testsuite or testsuites")
    prefix = namespace + "}" if namespace else ""
    suite_tag = prefix + "testsuite"
    suites = [root] if name == "testsuite" else list(reversed(root.findall(suite_tag)))
    leaf_suites = both_zero = both_zero_with_diagnostics = 0
    compared = 0
    differences = []
    unreported = 0
    disabled_declarations = []
    fields = [("skipped", "skipped")] if skips else [("failures", "failure"), ("errors", "error")]
    suite_index = 0
    while suites:
        suite = suites.pop()
        suite_index += 1
        children = suite.findall(suite_tag)
        if children:
            suites.extend(reversed(children))
            continue
        leaf_suites += 1
        zero_fields = 0
        has_diagnostics = False
        cases = suite.findall(prefix + "testcase")
        for field, kind in fields:
            value = (suite.get(field) or "").strip()
            counts = [len(case.findall(prefix + kind)) for case in cases]
            affected = sum(count > 0 for count in counts)
            numeric = value.isascii() and value.isdecimal()
            if skips and "disabled" in suite.attrib:
                disabled_declarations.append({"suiteIndex": suite_index, "suite": suite.get("name"),
                                              "disabledAttribute": suite.get("disabled"),
                                              "skippedAttribute": suite.get("skipped"),
                                              "casesWithSkippedElement": affected})
            if numeric:
                compared += 1
                zero_fields += int(value) == 0
                has_diagnostics |= affected > 0
            elif skips:
                unreported += 1
            if (numeric and int(value) != affected) or (skips and not numeric and affected):
                differences.append({"suiteIndex": suite_index, "suite": suite.get("name"),
                                    "field": field, "declared": int(value) if numeric else None,
                                    "affectedCases": affected, "diagnostics": sum(counts)})
        if zero_fields == 2:
            both_zero += 1
            both_zero_with_diagnostics += has_diagnostics
    result = {"comparedFields": compared, "differences": differences}
    if not skips:
        result.update(leafSuites=leaf_suites, bothZeroLeafSuites=both_zero,
                      bothZeroLeafSuitesWithDiagnostics=both_zero_with_diagnostics)
    if skips:
        result["withoutNumericCounter"] = unreported
        if disabled_declarations:
            result["disabledDeclarations"] = disabled_declarations
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report")
    parser.add_argument("--skips", action="store_true", help="audit skipped cases, including missing counters")
    args = parser.parse_args()
    try:
        print(json.dumps(compare(ElementTree.parse(args.report).getroot(), args.skips), indent=2))
    except (OSError, ElementTree.ParseError, ValueError) as error:
        parser.error(str(error))
