"""Compare pytest's terminal and JUnit evidence for the same test in six runs."""

import os
import subprocess
import sys
import tempfile
from pathlib import Path
from xml.etree import ElementTree


TEST_SOURCE = """\
import os
import pytest

case = os.environ["CASE"]

@pytest.mark.skipif(case == "skip", reason="unsupported platform")
@pytest.mark.xfail(case in {"xfail", "xpass", "strict"}, strict=case == "strict", reason="issue 123")
def test_checkout():
    assert case not in {"xfail", "failure"}
"""


def replay(directory):
    (directory / "test_orders.py").write_text(TEST_SOURCE, encoding="utf-8")
    (directory / "pytest.ini").write_text("[pytest]\njunit_family=xunit2\n", encoding="utf-8")
    cases = [
        ("pass", 0, "1 passed", []),
        ("skip", 0, "1 skipped", [("skipped", "pytest.skip")]),
        ("xfail", 0, "1 xfailed", [("skipped", "pytest.xfail")]),
        ("xpass", 0, "1 xpassed", []),
        ("strict", 1, "1 failed", [("failure", None)]),
        ("failure", 1, "1 failed", [("failure", None)]),
    ]
    print("case\texit\tterminal\tJUnit outcome")
    for case, code, summary, outcomes in cases:
        report = directory / f"{case}.xml"
        result = subprocess.run(
            [sys.executable, "-m", "pytest", "-q", "-rxX", "-c", "pytest.ini",
             f"--junitxml={report}", "test_orders.py"],
            cwd=directory, env={**os.environ, "CASE": case, "PYTEST_ADDOPTS": "",
                                "PYTEST_PLUGINS": "", "PYTEST_DISABLE_PLUGIN_AUTOLOAD": "1"},
            capture_output=True, text=True, check=False,
        )
        lines = result.stdout.splitlines()
        if result.returncode != code or not lines or summary not in lines[-1]:
            raise RuntimeError(f"{case}: expected {summary!r} and exit {code}\n{result.stdout}{result.stderr}")
        suite = ElementTree.parse(report).find("testsuite")
        if suite is None or suite.get("skipped") != str(int(case in {"skip", "xfail"})):
            raise RuntimeError(f"{case}: unexpected suite-level skip count")
        nodes = suite.findall("testcase")
        if len(nodes) != 1 or (nodes[0].get("classname"), nodes[0].get("name")) != ("test_orders", "test_checkout"):
            raise RuntimeError(f"{case}: missing or ambiguous testcase identity")
        observed = [(child.tag, child.get("type")) for child in nodes[0]
                    if child.tag in {"skipped", "error", "failure"}]
        if observed != outcomes:
            raise RuntimeError(f"{case}: expected {outcomes}, observed {observed}")
        if case == "strict" and "XPASS(strict)" not in result.stdout:
            raise RuntimeError("Missing strict unexpected-pass diagnostic")
        print(f"{case}\t{code}\t{summary}\t{observed}")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        replay(Path(folder))
