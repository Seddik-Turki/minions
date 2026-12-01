"""Replay a TAP triage case with the installed Node.js runner and synthetic tests."""
from pathlib import Path
import subprocess
import tempfile


def main():
    with tempfile.TemporaryDirectory() as folder:
        fixture = Path(folder) / "triage.test.cjs"
        for options, expected_exit in [("{todo:true}", 0), ("{}", 1)]:
            fixture.write_text(
                "const test = require('node:test');\n"
                "for (let i=0; i<1000; i++) test('control ' + i, () => {});\n"
                f"test('intermittent example', {options}, () => {{ throw Error('sample'); }});\n",
                encoding="utf8",
            )
            run = subprocess.run(["node", "--test", "--test-reporter=tap", str(fixture)],
                                 capture_output=True, text=True, timeout=60)
            lines = run.stdout.splitlines()
            results = [line for line in lines if line.startswith("not ok ")]
            expected_result = "not ok 1001 - intermittent example" + (" # TODO" if expected_exit == 0 else "")
            expected_summary = {"# tests 1001", "# pass 1000", f"# fail {expected_exit}",
                                f"# todo {1 - expected_exit}"}
            if run.returncode != expected_exit or results != [expected_result] or not expected_summary.issubset(lines):
                raise SystemExit(f"Unexpected TAP result: exit={run.returncode}, rows={results}, tail={lines[-10:]}")
            print(f"{len(lines)} lines, exit {run.returncode}, {results[0]}, "
                  f"{next(line for line in lines if line.startswith('# fail '))}")


if __name__ == "__main__":
    main()
