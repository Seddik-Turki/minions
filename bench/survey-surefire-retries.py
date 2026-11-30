"""Audit testcase counts and retry elements in pinned Surefire parser fixtures."""
from collections import Counter
from pathlib import Path
import argparse
import subprocess
from xml.etree import ElementTree

COMMIT = "ea9f049756acf7a3be5234061624c02bd725c9d3"
DIRECTORY = "surefire-report-parser/src/test/resources/fixture/testsuitexmlparser"
RETRIES = {"flakyFailure", "flakyError", "rerunFailure", "rerunError"}


def audit(repo):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args])

    for name in git("ls-tree", "--name-only", COMMIT + ":" + DIRECTORY).decode().splitlines():
        if not name.startswith("TEST-") or not name.endswith(".xml"):
            continue
        suite = ElementTree.fromstring(git("show", f"{COMMIT}:{DIRECTORY}/{name}"))
        cases = suite.findall("testcase")
        outcomes = Counter(child.tag for case in cases for child in case)
        print(name, "declared", suite.get("tests"), "cases", len(cases),
              "failure/error elements", outcomes["failure"] + outcomes["error"])
        for case in cases:
            retries = Counter(child.tag for child in case if child.tag in RETRIES)
            if retries:
                print(" ", case.get("name"), dict(sorted(retries.items())))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path, help="apache/maven-surefire checkout containing the pinned commit")
    audit(parser.parse_args().repo)
