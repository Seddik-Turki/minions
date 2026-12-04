"""Compare original Python identifier spellings with the names stored by the parser."""
import argparse
import ast
import dis
import io
import hashlib
import os
import json
import platform
import sys
import sysconfig
import tokenize
import unicodedata
from collections import Counter
from contextlib import redirect_stdout
from pathlib import Path
from types import CodeType


# Executable fixtures are fixed here. Saved worker text is only ever parsed as JSON.
SOURCES = (
    "score = 3\n\uff53core = 8\nbook = {'score': 4, '\uff53core': 9}\nprint(score, book['score'])",
    "A = 6\n\u0410 = 2\nbook = {'A': 3, '\u0410': 5}\nprint(\u0410, book['A'])",
    "fi = 5\ndef read():\n    \ufb01 = 9\n    return fi\nprint(fi, read())",
)


def expected_answer(source):
    code = compile(source, "<rename fixture>", "exec")
    target = ast.parse(source).body[0].targets[0].id
    lines = set()
    # These fixtures contain module assignments and ordinary function bodies.
    for scope in [code, *(c for c in code.co_consts if isinstance(c, CodeType))]:
        ops = {"LOAD_GLOBAL", "STORE_GLOBAL"}
        if scope is code:
            ops.update(("LOAD_NAME", "STORE_NAME"))
        for instruction in dis.get_instructions(scope):
            if instruction.opname in ops and instruction.argval == target:
                lines.add(instruction.positions.lineno)
    output = io.StringIO()
    with redirect_stdout(output):
        exec(code, {})
    return {"printed": output.getvalue().removesuffix("\n"), "lines": sorted(lines)}


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate answer field")
    return fields


def replay(receipt):
    if [case["source"] for case in receipt["cases"]] != list(SOURCES):
        raise ValueError("Receipt differs from the three executable fixtures")
    expected = [expected_answer(source) for source in SOURCES]
    for case, answer in zip(receipt["cases"], expected):
        if any(json.dumps(case[key]) != json.dumps(value) for key, value in answer.items()):
            raise ValueError("Saved answer key disagrees with CPython")
    arms = {name: {"passedCases": [], "requests": 0, "inputTokens": 0, "outputTokens": 0}
            for name in ("sourceOnly", "parserEvidence")}
    seen = set()
    for run in receipt["runs"]:
        number, guided = run["case"], run["guided"]
        if type(number) is not int or not 1 <= number <= len(expected) or type(guided) is not bool:
            raise ValueError("Unknown case or arm")
        if (number, guided) in seen or run["status"] != "completed":
            raise ValueError("Expected one completed run per case and arm")
        seen.add((number, guided))
        arm = arms["parserEvidence" if guided else "sourceOnly"]
        try:
            actual = json.loads(run["answer"], object_pairs_hook=unique_fields)
        except ValueError:
            actual = None
        if json.dumps(actual, sort_keys=True) == json.dumps(expected[number - 1], sort_keys=True):
            arm["passedCases"].append(number)
        for attempt in run["attempts"]:
            for field in ("requests", "inputTokens", "outputTokens"):
                arm[field] += attempt[field]
    if len(seen) != 2 * len(expected):
        raise ValueError("Missing paired run")
    return {"expected": expected, "arms": arms}


def repeated_methods(tree):
    """Group immediate method declarations in each individual class body."""
    for cls in ast.walk(tree):
        if not isinstance(cls, ast.ClassDef):
            continue
        methods = {}
        for stmt in cls.body:
            if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                methods.setdefault(stmt.name, []).append(stmt)
        for name, definitions in methods.items():
            if len(definitions) < 2:
                continue
            first, *later = definitions
            getter = any(isinstance(d, ast.Name) and d.id == "property" for d in first.decorator_list)
            accessors = all(any(isinstance(d, ast.Attribute) and d.attr in {"getter", "setter", "deleter"}
                                and isinstance(d.value, ast.Name) and d.value.id == name
                                for d in method.decorator_list) for method in later)
            yield cls, name, definitions, getter and accessors


def method_index(path):
    with tokenize.open(path) as handle:
        tree = ast.parse(handle.read(), filename=str(path))
    groups = []
    for cls, name, definitions, pattern in repeated_methods(tree):
        groups.append({
            "class": cls.name, "classLine": cls.lineno, "method": name,
            "propertySyntax": pattern,
            "definitions": [{"line": method.lineno, "endLine": method.end_lineno,
                             "decorators": [ast.unparse(d) for d in method.decorator_list]}
                            for method in definitions],
        })
    return {"groups": groups}


def survey_stdlib(root):
    manifest = hashlib.sha256()
    report = {"python": platform.python_version(), "files": 0, "parsed": 0, "nameNodes": 0,
              "nonAsciiNames": 0, "changedNames": 0, "filesWithChangedNames": 0, "unparsed": []}
    def fail_walk(error):
        raise error

    report["repeatedMethodGroups"] = 0
    report["propertyPatternGroups"] = 0
    report["parsedFilesWithNonAsciiText"] = 0
    for directory, children, files in os.walk(root, onerror=fail_walk):
        children[:] = sorted(d for d in children if d not in {"site-packages", "dist-packages", "__pycache__"})
        for filename in sorted(files):
            if not filename.endswith(".py"):
                continue
            path = Path(directory) / filename
            relative = path.relative_to(root).as_posix()
            manifest.update(relative.encode() + b"\0" + hashlib.sha256(path.read_bytes()).digest())
            report["files"] += 1
            try:
                with tokenize.open(path) as handle:
                    source = handle.read()
                tree = ast.parse(source, filename=relative)
            except (SyntaxError, UnicodeError) as exc:
                report["unparsed"].append({"file": relative, "error": type(exc).__name__})
                continue
            report["parsed"] += 1
            report["parsedFilesWithNonAsciiText"] += not source.isascii()
            for _, _, _, property_pattern in repeated_methods(tree):
                report["repeatedMethodGroups"] += 1
                report["propertyPatternGroups"] += property_pattern
            # AST columns count UTF-8 bytes after source decoding.
            lines = source.encode("utf-8").split(b"\n")
            changed = 0
            for node in ast.walk(tree):
                if isinstance(node, ast.Name):
                    spelling = lines[node.lineno - 1][node.col_offset:node.end_col_offset].decode()
                    report["nameNodes"] += 1
                    report["nonAsciiNames"] += not spelling.isascii()
                    changed += spelling != node.id
            report["changedNames"] += changed
            report["filesWithChangedNames"] += bool(changed)
    report["manifestSha256"] = manifest.hexdigest()
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--stdlib", action="store_true", help="scan ast.Name occurrences in this installation")
    modes.add_argument("--replay-renames", action="store_true", help="score the bundled six-run receipt (Python 3.11+)")
    modes.add_argument("--repeated-methods", type=Path, metavar="FILE",
                       help="index repeated direct class methods and their decorator expressions")
    args = parser.parse_args()
    if args.repeated_methods is not None:
        try:
            index = method_index(args.repeated_methods)
        except (OSError, SyntaxError, UnicodeError) as exc:
            parser.exit(1, f"{exc}\n")
        print(json.dumps(index, indent=2))
        return
    if args.stdlib:
        print(json.dumps(survey_stdlib(Path(sysconfig.get_path("stdlib"))), indent=2))
        return
    if args.replay_renames:
        path = Path(__file__).with_name("receipts") / "python-identifier-renames.json"
        print(json.dumps(replay(json.loads(path.read_text(encoding="utf-8-sig"))), indent=2))
        return
    groups = Counter()
    changed = 0
    for value in range(sys.maxunicode + 1):
        spelling = chr(value)
        if not spelling.isidentifier():
            continue
        name = ast.parse(spelling, mode="eval").body.id
        assert name == unicodedata.normalize("NFKC", spelling)
        changed += spelling != name
        groups[name] += 1

    source = "K = 1\n\u212a = 2\nvalues = {'K': 1, '\u212a': 2}\nprint(K, len(values), values['K'])"
    namespace = {}
    exec(source, namespace)
    assert namespace["K"] == 2 and namespace["values"] == {"K": 1, "\u212a": 2}
    print(json.dumps({
        "python": platform.python_version(), "unicode": unicodedata.unidata_version,
        "singleCharacterIdentifiers": groups.total(), "parsedNames": len(groups),
        "changedSpellings": changed, "sharedNames": sum(n > 1 for n in groups.values()),
    }))


if __name__ == "__main__":
    main()
