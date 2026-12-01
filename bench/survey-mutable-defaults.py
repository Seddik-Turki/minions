"""Inventory literal mutable defaults in CPython 3.12.0 and check three API behaviors."""
import ast
import difflib
import hashlib
import json
from multiprocessing.managers import MakeProxyType
from pathlib import Path, PurePosixPath
import sys
import tarfile
from xml.etree.ElementTree import _Element_Py


def survey(archive):
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != "795c34f44df45a0e9b9710c8c71c15c671871524cd412ca14def212e8ccb155d":
            raise ValueError("Expected the Python-3.12.0.tar.xz release archive")
    files = defaults = 0
    with tarfile.open(archive, "r:xz") as source:
        for member in source:
            path = PurePosixPath(member.name)
            if (not member.isfile() or path.parts[:2] != ("Python-3.12.0", "Lib")
                    or path.suffix != ".py" or {"test", "tests"}.intersection(path.parts)):
                continue
            tree = ast.parse(source.extractfile(member).read())
            files += 1
            for node in ast.walk(tree):
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    defaults += sum(isinstance(d, (ast.List, ast.Set, ast.Dict))
                                    for d in node.args.defaults + node.args.kw_defaults)
    print(f"{files} library files; {defaults} list, set or dict literal defaults")


def check_runtime():
    assert MakeProxyType("Example", ()) is MakeProxyType("Example", ())
    first, second = _Element_Py("a"), _Element_Py("b")
    first.attrib["changed"] = "yes"
    assert second.attrib == {} and first.attrib is not second.attrib
    def numbers():
        return [left[0] for left, right, changed in difflib._mdiff(["a\n", "b\n"], ["a\n", "b\n"])]
    assert numbers() == numbers() == [1, 2]
    print(sys.version.split()[0], "proxy identity, element isolation and fresh per-diff counters verified")


def review_controls():
    # Both APIs use the same implementation, but each has its own function object.
    def make_api():
        def collect(label, entries=[]):
            entries.append(label)
            return list(entries)
        return collect

    cases = [
        ("A", "Return all labels submitted to this collector since it was created."),
        ("B", "Each submission starts a new record containing only its own label."),
    ]
    for identifier, contract in cases:
        api = make_api()
        first, second = api("red"), api("blue")
        fresh = make_api()("green")
        assert (first, second, fresh) == (["red"], ["red", "blue"], ["green"])
        print(json.dumps({"id": identifier, "contract": contract, "first": first,
                          "second": second, "first_on_separate_collector": fresh}))


if __name__ == "__main__":
    if sys.version_info[:2] != (3, 12):
        raise SystemExit("Run with Python 3.12")
    if sys.argv[1:] == ["--controls"]:
        review_controls()
        raise SystemExit
    survey(Path(sys.argv[1]))
    check_runtime()
