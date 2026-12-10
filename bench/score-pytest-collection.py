"""Replay selection against pytest 8.4.2 in a disposable synthetic project."""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

receipt = json.loads((Path(__file__).parent / "receipts/pytest-collection.json").read_text(encoding="utf-8"))
with TemporaryDirectory() as scratch:
    root = Path(scratch)
    (root / "pytest.ini").write_text("[pytest]\nmarkers =\n    slow\n    cache\n    network\n")
    for name, source in receipt["files"].items():
        (root / name).write_text(source, encoding="utf-8")
    results = {}
    env = dict(os.environ, PYTEST_DISABLE_PLUGIN_AUTOLOAD="1", PYTEST_ADDOPTS="", PYTEST_PLUGINS="")
    for name, args in receipt["commands"].items():
        cmd = [sys.executable, "-m", "pytest", "--collect-only", "-q", *args]
        run = subprocess.run(cmd, cwd=root, env=env, capture_output=True, text=True)
        if run.returncode not in (0, 5):
            raise RuntimeError(run.stdout + run.stderr)
        results[name] = [line for line in run.stdout.splitlines() if line.startswith("test_") and "::" in line]
if "--expected" in sys.argv:
    print(json.dumps(results))
elif receipt["expected"] != results:
    raise ValueError("Local collection differs from the receipt")
else:
    print("All five collection results reproduced")
