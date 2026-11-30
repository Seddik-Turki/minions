"""Audit testcase counts and retry elements in pinned Surefire parser fixtures."""
from collections import Counter
from pathlib import Path
import argparse
import subprocess
from xml.etree import ElementTree

COMMIT = "ea9f049756acf7a3be5234061624c02bd725c9d3"
DIRECTORY = "surefire-report-parser/src/test/resources/fixture/testsuitexmlparser"
RETRIES = {"flakyFailure", "flakyError", "rerunFailure", "rerunError"}


def audit(repo, retry_details=False):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args])

    for name in git("ls-tree", "--name-only", COMMIT + ":" + DIRECTORY).decode().splitlines():
        if not name.startswith("TEST-") or not name.endswith(".xml"):
            continue
        suite = ElementTree.fromstring(git("show", f"{COMMIT}:{DIRECTORY}/{name}"))
        cases = suite.findall("testcase")
        if retry_details:
            for case in cases:
                prefix = "at " + case.get("classname", "") + "."
                for child in case:
                    if child.tag in RETRIES:
                        frames = (child.findtext("stackTrace") or "").splitlines()
                        frame = next((line.strip() for line in frames if line.strip().startswith(prefix)), "unavailable")
                        print(" | ".join((name, case.get("name", ""), child.tag,
                                          child.get("type", ""), child.get("message", ""), frame)))
            continue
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
    parser.add_argument("--retry-details", action="store_true", help="Emit the message and first testcase-class frame for each retry element")
    args = parser.parse_args()
    audit(args.repo, args.retry_details)
