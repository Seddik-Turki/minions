"""Replay a local google.auth shadow against an isolated public google-auth installation."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


def observe(directory):
    probe = """
import importlib
from importlib.metadata import distribution
import json
from pathlib import Path
import sys

project = Path(sys.argv[1])
sys.path.insert(0, str(project))
dist = distribution("google-auth")
name = "google/auth/__init__.py"
record = next(item for item in dist.files if item.as_posix() == name)
installed = Path(dist.locate_file(record))
loaded = Path(importlib.import_module("google.auth").__file__)
print(json.dumps({"distribution": dist.metadata["Name"], "version": dist.version,
                  "record": name, "loadedRecordedFile": loaded.samefile(installed),
                  "loadedProjectFile": loaded.is_relative_to(project)}))
"""
    output = subprocess.check_output([sys.executable, "-I", "-c", probe, str(directory)], cwd=directory)
    return json.loads(output)


def replay():
    with TemporaryDirectory() as folder:
        project = Path(folder).resolve()
        baseline = observe(project)
        package = project / "google"
        (package / "auth").mkdir(parents=True)
        (package / "__init__.py").write_bytes(b"")
        (package / "auth" / "__init__.py").write_bytes(b"")
        shadowed = observe(project)
    assert baseline["loadedRecordedFile"] and not baseline["loadedProjectFile"]
    assert shadowed["loadedProjectFile"] and not shadowed["loadedRecordedFile"]
    assert all(baseline[key] == shadowed[key] for key in ("distribution", "version", "record"))
    return {"emptyProject": baseline, "localPackage": shadowed}


if __name__ == "__main__":
    print(json.dumps(replay(), indent=2))
