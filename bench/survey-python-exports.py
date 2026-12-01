"""Survey archived CPython library sources and replay six fixed star-import examples."""
import argparse
import ast
from collections import Counter
import json
from importlib.util import resolve_name
from pathlib import Path, PurePosixPath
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


def module_name(path):
    parts = PurePosixPath(path).with_suffix("").parts[1:]
    return ".".join(parts[:-1] if parts[-1] == "__init__" else parts)


def star_imports(tree, path):
    module = module_name(path)
    package = module if path.endswith("/__init__.py") else module.rpartition(".")[0]
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and any(alias.name == "*" for alias in node.names):
            reference = "." * node.level + (node.module or "")
            try:
                target = resolve_name(reference, package)
            except ImportError:
                continue
            yield {"module": target, "file": path, "line": node.lineno}


def survey(repo, revision, declarations=None, imports=None):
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
                if imports is not None:
                    imports.extend(star_imports(tree, name))
                if any(isinstance(n, ast.Name) and n.id == "__all__" for n in ast.walk(tree)):
                    counts["referencesAll"] += 1
                assignments = [n.value for n in tree.body if isinstance(n, ast.Assign)
                               and any(isinstance(t, ast.Name) and t.id == "__all__" for t in n.targets)]
                if assignments:
                    counts["directAssignments"] += 1
                literals = [v for v in assignments if isinstance(v, (ast.List, ast.Tuple))
                            and all(isinstance(e, ast.Constant) and isinstance(e.value, str)
                                    for e in v.elts)]
                if literals:
                    counts["directLiteralAssignments"] += 1
                if declarations is not None and len(assignments) == len(literals) == 1:
                    declarations[name] = {e.value for e in literals[0].elts}
    return {"commit": commit, "counts": dict(counts)}


def compare(repo, before, after):
    old, new = {}, {}
    baseline = survey(repo, before, old)
    imports = []
    candidate = survey(repo, after, new, imports)
    common = sorted(old.keys() & new.keys())
    changes = {name: {"added": sorted(new[name] - old[name]),
                      "removed": sorted(old[name] - new[name])}
               for name in common if old[name] != new[name]}
    changed_modules = {module_name(path) for path in changes}
    sites = [site for site in imports if site["module"] in changed_modules]
    return {"before": baseline, "after": candidate, "commonEligibleFiles": len(common),
            "changedFiles": changes, "candidateStarImports": sites}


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
    parser.add_argument("--compare", metavar="SECOND_REVISION")
    args = parser.parse_args()
    result = (compare(args.repo, args.revision, args.compare) if args.compare else
              {"survey": survey(args.repo, args.revision), "observed": replay()})
    print(json.dumps(result, indent=2))
