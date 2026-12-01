"""Replay the unittest -k benchmark using discovery and execution in a temporary suite."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

FIXTURE = Path(__file__).with_name("receipts") / "unittest-selection.json"

if __name__ == "__main__":
    fixture = json.loads(FIXTURE.read_text(encoding="utf8"))
    predicted = json.loads(fixture["answer"])
    with tempfile.TemporaryDirectory() as temp:
        suite = Path(temp) / "test_parser.py"
        source = ["import unittest", "", "class ParserTests(unittest.TestCase):"]
        for name in fixture["methods"]:
            if not name.isidentifier() or not name.startswith("test_"):
                raise ValueError("Invalid synthetic test name")
            source.extend([f"    def {name}(self):", "        print(self._testMethodName)"])
        suite.write_text("\n".join(source) + "\n", encoding="utf8")
        observed = {}
        for case, patterns in fixture["invocations"]:
            flags = [arg for pattern in patterns for arg in ("-k", pattern)]
            run = subprocess.run([sys.executable, "-E", "-s", "-m", "unittest", "-v", *flags, "test_parser"],
                                 cwd=temp, capture_output=True, text=True)
            selected = sorted(run.stdout.splitlines())
            if run.returncode != 0 and not (run.returncode == 5 and not selected and "Ran 0 tests" in run.stderr):
                raise RuntimeError(run.stderr)
            observed[case] = {"selected": selected, "exitCode": run.returncode, "exact": sorted(predicted[case]) == selected}
    print(json.dumps(observed, indent=2))
