"""Survey archived CPython library sources and replay six fixed star-import examples."""
import argparse
import ast
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import ModuleType
import warnings
from zipfile import ZipFile

CASES = {
    "A": "from math import sqrt as root\n_hidden = 1\nvisible = 2",
    "B": "__all__ = ['_hidden']\n_hidden = 1\nvisible = 2",
    "C": "__all__ = []\nvisible = 2",
    "D": "visible = 2\ndef __dir__():\n    return ['advertised']",
    "E": "__all__ = ['legacy']\ndef __getattr__(name):\n    if name == 'legacy': return 42\n    raise AttributeError(name)",
    "F": "__all__ = ['old']\nalias = __all__\nalias.append('new')\nold = new = 1"
}


def survey(repo, revision):
    commit = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "--verify",
                                      "--end-of-options", revision + "^{commit}"], text=True).strip()
    counts = Counter()
    with TemporaryDirectory() as temp:
        output = Path(temp) / "source.zip"
        subprocess.run(["git", "-C", str(repo), "archive", "--format=zip", "-o", str(output),
                        commit, "--", "Lib"], check=True)
        with ZipFile(output) as archive:
            for name in archive.namelist():
                if not name.endswith(".py") or {"test", "tests"}.intersection(name.split("/")):
                    continue
                counts["files"] += 1
                try:
                    with warnings.catch_warnings():
                        warnings.simplefilter("ignore", SyntaxWarning)
                        tree = ast.parse(archive.read(name), filename=name)
                except (SyntaxError, UnicodeError):
                    counts["unparsed"] += 1
                    continue
                if any(isinstance(n, ast.Name) and n.id == "__all__" for n in ast.walk(tree)):
                    counts["referencesAll"] += 1
                assignments = [n.value for n in tree.body if isinstance(n, ast.Assign)
                               and any(isinstance(t, ast.Name) and t.id == "__all__" for t in n.targets)]
                if assignments:
                    counts["directAssignments"] += 1
                if any(isinstance(v, (ast.List, ast.Tuple)) and all(isinstance(e, ast.Constant)
                       and isinstance(e.value, str) for e in v.elts) for v in assignments):
                    counts["directLiteralAssignments"] += 1
    return {"commit": commit, "counts": dict(counts)}


def replay():
    result = {}
    for key, source in CASES.items():
        name = "_minions_fixture_" + key
        module = ModuleType(name)
        sys.modules[name] = module
        try:
            exec(source, module.__dict__)
            destination = {}
            exec(f"from {name} import *", destination)
            result[key] = sorted(destination.keys() - {"__builtins__"})
        finally:
            del sys.modules[name]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("revision")
    args = parser.parse_args()
    print(json.dumps({"survey": survey(args.repo, args.revision), "observed": replay()}, indent=2))
