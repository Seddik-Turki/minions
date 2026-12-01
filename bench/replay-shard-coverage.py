"""Compare shard reports with a combined run using coverage.py 7.6.12."""
import json
from pathlib import Path
import shutil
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


def compare_checkout_paths(directory):
    from coverage import CoverageData

    roots = [directory / "runner-a", directory / "runner-b"]
    for root in roots:
        root.mkdir()
        for filename in ("fixture.py", "runner.py"):
            shutil.copyfile(directory / filename, root / filename)

    for relative in (False, True):
        shards = []
        for root, mode in zip(roots, ("a", "b")):
            config = root / ".coveragerc"
            config.write_text(f"[run]\nrelative_files = {relative}\n", encoding="utf-8")
            data = root / ".coverage.shard"
            subprocess.run([sys.executable, "-m", "coverage", "run", "--data-file", data,
                            "runner.py", mode], cwd=root, check=True)
            shards.append(data)
        merged = directory / f"combined-{relative}"
        subprocess.run([sys.executable, "-m", "coverage", "combine", "--data-file", merged,
                        *shards], cwd=roots[0], check=True)
        data = CoverageData(basename=str(merged))
        data.read()
        rows = {path: set(data.lines(path)) for path in data.measured_files()
                if Path(path).name == "fixture.py"}
        if relative:
            assert list(rows.values()) == [set(range(1, 9))], rows
        else:
            assert len(rows) == 2, rows
            assert rows[str(roots[0] / "fixture.py")] == {1, 2, 3, 4, 5, 8}
            assert rows[str(roots[1] / "fixture.py")] == {1, 2, 5, 6, 7, 8}
        print(f"relative_files={relative}: {len(rows)} fixture path(s), "
              f"executed line counts {sorted(map(len, rows.values()))}.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        directory = Path(temp).resolve()
        replay(directory)
        compare_checkout_paths(directory)
