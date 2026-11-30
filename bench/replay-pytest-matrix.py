"""Reproduce a CI matrix with a conditional expected failure and exception filter."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

TEST = """import os
import pytest

@pytest.mark.xfail(os.environ["ENGINE"] == "legacy", raises=ValueError, strict=True, reason="legacy decoder")
def test_decode():
    outcome = os.environ["OUTCOME"]
    if outcome == "value":
        raise ValueError("invalid record")
    if outcome == "type":
        raise TypeError("invalid record")
"""

CASES = [
    ("A", "legacy", "value", 0, "1 xfailed"),
    ("B", "legacy", "ok", 1, "[XPASS(strict)]"),
    ("C", "legacy", "type", 1, "TypeError: invalid record"),
    ("D", "modern", "ok", 0, "1 passed"),
    ("E", "modern", "value", 1, "ValueError: invalid record"),
]

def run_job(scratch, engine, outcome):
    env = dict(os.environ, ENGINE=engine, OUTCOME=outcome,
               PYTEST_DISABLE_PLUGIN_AUTOLOAD="1", PYTEST_ADDOPTS="")
    return subprocess.run([sys.executable, "-m", "pytest", "-q", "--color=no"],
                          cwd=scratch, env=env, capture_output=True, text=True)


if __name__ == "__main__":
    with TemporaryDirectory() as scratch:
        for marked in (True, False):
            source = TEST if marked else "\n".join(
                line for line in TEST.splitlines() if not line.startswith("@pytest.mark.xfail"))
            Path(scratch, "test_decode.py").write_text(source, encoding="utf8")
            for job, engine, outcome, code, evidence in CASES:
                if not marked:
                    code = 0 if outcome == "ok" else 1
                    evidence = "1 passed" if code == 0 else "1 failed"
                run = run_job(scratch, engine, outcome)
                if run.returncode != code or evidence not in run.stdout:
                    raise RuntimeError(run.stdout + run.stderr)
                print(job, "marked" if marked else "unmarked", engine, outcome, "exit", code, evidence)
