"""Recompute the recorded Surefire trial scores offline with Python's XML parser."""
from collections import Counter
import json
from pathlib import Path
from xml.parsers import expat


def exceptional_cases(xml):
    parser = expat.ParserCreate()
    stack = []
    rows = []
    identity = None
    opening_line = None
    children = set()

    def start(tag, attrs):
        nonlocal identity, opening_line
        if tag == "testcase" and stack[-1:] == ["testsuite"]:
            identity = attrs["classname"] + "." + attrs["name"]
            opening_line = parser.CurrentLineNumber
            children.clear()
        elif identity is not None and stack[-1:] == ["testcase"]:
            children.add(tag)
        stack.append(tag)

    def end(tag):
        nonlocal identity
        stack.pop()
        if tag == "testcase" and stack[-1:] == ["testsuite"]:
            status = next((s for s in ("error", "failure", "skipped") if s in children), None)
            if status is None and children & {"flakyFailure", "flakyError"}:
                status = "flaky pass"
            if status:
                rows.append([identity, status, opening_line])
            identity = None

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.Parse(xml, True)
    return rows


def score(expected, answer):
    rows = [line.split(" | ", 2) for line in answer.splitlines()]
    if any(len(row) != 3 for row in rows):
        raise ValueError("Expected three columns in every answer row")

    def matches(column):
        truth = Counter((row[0], str(row[column])) for row in expected)
        guesses = Counter((row[0], row[column]) for row in rows)
        return (truth & guesses).total()

    return matches(1), matches(2)


control = """<testsuite>
<testcase classname="A" name="run"><system-out><![CDATA[<error/>]]></system-out></testcase>
<!-- <testcase classname="X" name="bad"><failure/></testcase> -->
<testcase classname="A" name="run">
  <flakyError><stackTrace>&lt;error/&gt;</stackTrace></flakyError></testcase>
<testcase classname="A" name="run"><failure/><rerunError/></testcase>
</testsuite>"""
assert exceptional_cases(control) == [["A.run", "flaky pass", 4], ["A.run", "failure", 6]]
assert score(exceptional_cases(control), "A.run | failure | 6\nA.run | failure | 6") == (1, 1)

path = Path(__file__).parent / "receipts/surefire-large.json"
receipt = json.loads(path.read_text(encoding="utf-8"))
xml = (path.parent / receipt["fixture"]).read_bytes()
expected = exceptional_cases(xml)
assert expected == receipt["expected"]
lines = xml.decode().splitlines()
assert receipt["selectedLines"] == [f"{n} | {lines[n - 1]}" for _, _, n in expected]
for run in receipt["runs"]:
    statuses, citations = score(expected, run["answer"])
    assert (statuses, citations) == (run["correctStatuses"], run["correctLineNumbers"])
    print(f"{run['input']}: {statuses}/{len(expected)} statuses, {citations}/{len(expected)} citations")
