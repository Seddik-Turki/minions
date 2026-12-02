"""Compare shard reports with a combined run using coverage.py 7.6.12."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


SHARD_A = {1, 2, 3, 4, 5, 8}
SHARD_B = {1, 2, 5, 6, 7, 8}
ALL_LINES = set(range(1, 9))


def check_equal(label, observed, expected):
    if observed != expected:
        raise ValueError(f"{label}: expected {expected!r}, got {observed!r}")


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

    branches = {}

    def measured_lines(data):
        coverage("json", "--data-file", data, "--include", "fixture.py", "-o", "report.json")
        report = json.loads((directory / "report.json").read_text(encoding="utf-8"))
        file = report["files"]["fixture.py"]
        check_equal(f"{data} statement count", file["summary"]["num_statements"], 8)
        check_equal(f"{data} possible branches", file["summary"]["num_branches"], 4)
        branches[data] = {tuple(arc) for arc in file["executed_branches"]}
        return set(file["executed_lines"])

    observed = {}
    for modes in ("a", "b", "ab"):
        data = ".coverage." + modes if modes != "ab" else "baseline"
        coverage("run", "--branch", "--data-file", data, "runner.py", modes)
        observed[modes] = measured_lines(data)
    coverage("combine", "--data-file", ".coverage", ".coverage.a", ".coverage.b")
    combined = measured_lines(".coverage")
    check_equal("shard A", observed["a"], SHARD_A)
    check_equal("shard B", observed["b"], SHARD_B)
    check_equal("single-run baseline", observed["ab"], ALL_LINES)
    check_equal("combined versus measured union", combined, observed["a"] | observed["b"])
    check_equal("combined versus baseline", combined, observed["ab"])
    check_equal("shard A branches", branches[".coverage.a"], {(2, 3), (5, 8)})
    check_equal("shard B branches", branches[".coverage.b"], {(2, 5), (5, 6)})
    check_equal("combined branches", branches[".coverage"], branches[".coverage.a"] | branches[".coverage.b"])
    check_equal("single run with both modes", branches["baseline"], {(2, 3), (5, 6)})
    print("Combined shards cover 4/4 branches. A single run with both modes covers 2/4.")
    print("Shard A 6/8, shard B 6/8, combined 8/8, single-run baseline 8/8.")


def compare_checkout_paths(directory):
    from coverage import CoverageData

    roots = [directory / "runner-a", directory / "runner-b"]
    for root in roots:
        root.mkdir()
        for filename in ("fixture.py", "runner.py"):
            shutil.copyfile(directory / filename, root / filename)

    for label, relative in (("absolute", False), ("relative", True), ("changed-source", True)):
        if label == "changed-source":
            # The current revision requires a new mode to reach lines 6 and 7.
            current = roots[0] / "fixture.py"
            current.write_text(current.read_text(encoding="utf-8").replace(
                "if 'b' in modes:", "if 'c' in modes:"), encoding="utf-8")
        shards = []
        for root, mode in zip(roots, ("a", "b")):
            config = root / ".coveragerc"
            config.write_text(f"[run]\nrelative_files = {relative}\n", encoding="utf-8")
            data = root / ".coverage.shard"
            subprocess.run([sys.executable, "-m", "coverage", "run", "--data-file", data,
                            "runner.py", mode], cwd=root, check=True)
            shards.append(data)
        merged = directory / f"combined-{label}"
        subprocess.run([sys.executable, "-m", "coverage", "combine", "--data-file", merged,
                        *shards], cwd=roots[0], check=True)
        data = CoverageData(basename=str(merged))
        data.read()
        rows = {path: set(data.lines(path)) for path in data.measured_files()
                if Path(path).name == "fixture.py"}
        expected = {"fixture.py": ALL_LINES} if relative else {
            str(roots[0] / "fixture.py"): SHARD_A,
            str(roots[1] / "fixture.py"): SHARD_B,
        }
        check_equal(f"relative_files={relative} paths and lines", rows, expected)
        print(f"{label} (relative_files={relative}): {len(rows)} fixture path(s), "
              f"executed line counts {sorted(map(len, rows.values()))}.")
        if label == "changed-source":
            def report(datafile):
                subprocess.run([sys.executable, "-m", "coverage", "json", "--data-file", datafile,
                                "--include", "fixture.py", "-o", "report.json"], cwd=roots[0], check=True)
                return json.loads((roots[0] / "report.json").read_text(encoding="utf-8"))["files"]["fixture.py"]

            # Collect the exact same A and B runs again, both against current source.
            baseline = directory / "both-on-current"
            for mode in ("a", "b"):
                subprocess.run([sys.executable, "-m", "coverage", "run", "--append", "--data-file", baseline,
                                "runner.py", mode], cwd=roots[0], check=True)
            mixed, clean = report(merged), report(baseline)
            check_equal("mixed-revision missing lines", mixed["missing_lines"], [])
            check_equal("current-revision missing lines", clean["missing_lines"], [6, 7])
            check_equal("current-revision covered lines", set(clean["executed_lines"]), SHARD_A)
            print("Mixed revisions report 8/8 on current source; rerunning both modes there covers 6/8.")



if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        directory = Path(temp).resolve()
        replay(directory)
        compare_checkout_paths(directory)
