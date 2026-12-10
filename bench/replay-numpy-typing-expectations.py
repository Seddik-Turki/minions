"""Compare matching negative typing-test expectations in two pinned NumPy releases."""
import argparse
import ast
from collections import defaultdict
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import tarfile


def fixtures(path, digest):
    data = path.read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected archive digest for {path}")
    found = {}
    with tarfile.open(fileobj=BytesIO(data), mode="r:gz") as archive:
        for member in archive:
            name = member.name.partition("/")[2]
            if not (member.isfile() and name.startswith("numpy/typing/tests/data/fail/") and name.endswith(".pyi")):
                continue
            source = archive.extractfile(member).read()
            markers = defaultdict(list)
            for number, line in enumerate(source.decode("utf8").splitlines(), 1):
                expression, delimiter, expected = line.partition("  # E: ")
                if delimiter:
                    markers[expression].append({"line": number, "expected": expected})
            found[name] = ast.dump(ast.parse(source)), markers
    return found


def compare(before, after):
    changed, ambiguous = [], []
    matched = 0
    for path in sorted(before.keys() & after.keys()):
        old_tree, old = before[path]
        new_tree, new = after[path]
        for expression in sorted(old.keys() & new.keys()):
            left, right = old[expression], new[expression]
            if len(left) != 1 or len(right) != 1:
                ambiguous.append({"path": path, "expression": expression, "before": left, "after": right})
                continue
            matched += 1
            if left[0]["expected"] != right[0]["expected"]:
                changed.append({"path": path, "expression": expression, "before": left[0],
                                "after": right[0], "sameSyntaxTree": old_tree == new_tree})
    return {"matchedExpressions": matched, "changed": changed, "ambiguous": ambiguous}


def one_sided(source, target):
    rows = []
    for path, (_, markers) in sorted(source.items()):
        other = target[path][1] if path in target else {}
        for expression in sorted(markers.keys() - other.keys()):
            for marker in markers[expression]:
                rows.append({"path": path, "expression": expression, **marker,
                             "commentOnly": expression.lstrip().startswith("#")})
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path, help="NumPy 2.1.3 PyPI source archive")
    parser.add_argument("after", type=Path, help="NumPy 2.2.3 PyPI source archive")
    parser.add_argument("--one-sided", action="store_true",
                        help="Include marker keys present in only one release, with their source locations")
    args = parser.parse_args()
    try:
        before = fixtures(args.before, "aa08e04e08aaf974d4458def539dece0d28146d866a39da5639596f4921fd761")
        after = fixtures(args.after, "dbdc15f0c81611925f382dfa97b3bd0bc2c1ce19d4fe50482cb0ddc12ba30020")
        report = compare(before, after)
        if args.one_sided:
            report["beforeOnly"] = one_sided(before, after)
            report["afterOnly"] = one_sided(after, before)
        print(json.dumps(report, separators=(",", ":")))
    except (ValueError, OSError, tarfile.TarError) as error:
        parser.exit(1, f"{error}\n")
