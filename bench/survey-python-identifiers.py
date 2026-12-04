"""Compare original Python identifier spellings with the names stored by the parser."""
import argparse
import ast
import dis
import io
import json
import platform
import sys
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--replay-renames", action="store_true", help="score the bundled six-run receipt (Python 3.11+)")
    if parser.parse_args().replay_renames:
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
