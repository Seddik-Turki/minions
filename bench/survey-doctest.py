"""Inventory doctests in installed standard-library source docstrings without executing examples."""
import ast
from collections import Counter
import doctest
import json
from pathlib import Path
import platform
import sysconfig
import tokenize
import warnings


def survey(root):
    totals = Counter()
    enabled = Counter()
    parser = doctest.DocTestParser()
    for path in sorted(root.rglob("*.py")):
        if {"site-packages", "test", "tests", "__pycache__"}.intersection(path.relative_to(root).parts):
            continue
        totals["files"] += 1
        try:
            with tokenize.open(path) as source, warnings.catch_warnings():
                warnings.simplefilter("ignore", SyntaxWarning)
                tree = ast.parse(source.read(), filename=str(path))
        except (SyntaxError, UnicodeError):
            totals["unparsedFiles"] += 1
            continue
        for node in ast.walk(tree):
            if not isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            doc = ast.get_docstring(node)
            if not doc or ">>>" not in doc:
                continue
            totals["candidateDocstrings"] += 1
            try:
                examples = parser.get_examples(doc)
            except ValueError:
                totals["unparsedDocstrings"] += 1
                continue
            for ex in examples:
                totals["examples"] += 1
                if ex.want:
                    totals["withExpectedOutput"] += 1
                if ex.options:
                    totals["withDirectives"] += 1
                for name, flag in doctest.OPTIONFLAGS_BY_NAME.items():
                    if ex.options.get(flag):
                        enabled[name] += 1
    return {"python": platform.python_version(), "platform": platform.system(),
            "counts": dict(totals), "examplesExplicitlyEnabling": dict(sorted(enabled.items()))}


if __name__ == "__main__":
    print(json.dumps(survey(Path(sysconfig.get_path("stdlib"))), indent=2))
