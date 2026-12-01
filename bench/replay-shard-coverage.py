"""Compare shard reports with a combined run using coverage.py 7.6.12."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile


def replay(directory):
    source = directory / "fixture.py"
    source.write_text(
        "total = 0\n"
        "if 'a' in modes:\n"
        "    total += 1\n"
        "    total += 2\n"
        "if 'b' in modes:\n"
        "    total += 4\n"
        "    total += 8\n"
        "result = total\n",
        encoding="utf-8",
    )
    (directory / "runner.py").write_text(
        "import runpy, sys\n"
        "runpy.run_path('fixture.py', init_globals={'modes': sys.argv[1]})\n",
        encoding="utf-8",
    )

    def coverage(*args):
        subprocess.run([sys.executable, "-m", "coverage", *args], cwd=directory, check=True)

    def measured_lines(data):
        coverage("json", "--data-file", data, "--include", "fixture.py", "-o", "report.json")
        report = json.loads((directory / "report.json").read_text(encoding="utf-8"))
        file = report["files"]["fixture.py"]
        assert file["summary"]["num_statements"] == 8
        return set(file["executed_lines"])

    observed = {}
    for modes in ("a", "b", "ab"):
        data = ".coverage." + modes if modes != "ab" else "baseline"
        coverage("run", "--data-file", data, "runner.py", modes)
        observed[modes] = measured_lines(data)
    coverage("combine", "--data-file", ".coverage", ".coverage.a", ".coverage.b")
    combined = measured_lines(".coverage")
    assert observed["a"] == {1, 2, 3, 4, 5, 8}
    assert observed["b"] == {1, 2, 5, 6, 7, 8}
    assert combined == observed["a"] | observed["b"] == observed["ab"] == set(range(1, 9))
    print("Shard A 6/8, shard B 6/8, combined 8/8, single-run baseline 8/8.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        replay(Path(temp))
