"""Count explicit pytest.mark.xfail calls in pinned public source distributions."""
import argparse
import ast
from collections import Counter
import hashlib
from pathlib import Path, PurePosixPath
import tarfile

RELEASES = {
    "numpy-2.2.3.tar.gz": "dbdc15f0c81611925f382dfa97b3bd0bc2c1ce19d4fe50482cb0ddc12ba30020",
    "pandas-2.2.3.tar.gz": "4f18ba62b61d7e192368b84517265a99b4d7ee8912f8708660fb4a366cc82667",
}


def survey(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != RELEASES.get(path.name):
        raise ValueError(f"Unexpected release archive: {path.name}")
    counts = Counter()
    with tarfile.open(path) as archive:
        for member in archive:
            name = PurePosixPath(member.name)
            if not member.isfile() or "tests" not in name.parts or name.suffix != ".py":
                continue
            counts["files"] += 1
            module = ast.parse(archive.extractfile(member).read(), filename=member.name)
            for node in ast.walk(module):
                if not isinstance(node, ast.Call) or ast.unparse(node.func) != "pytest.mark.xfail":
                    continue
                counts["calls"] += 1
                options = {kw.arg: kw.value for kw in node.keywords}
                if node.args or "condition" in options:
                    counts["condition argument"] += 1
                if "strict" in options:
                    counts["explicit strict"] += 1
                if "raises" in options:
                    counts["exception filter"] += 1
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives", nargs="+", type=Path)
    for path in parser.parse_args().archives:
        print(path.name, dict(survey(path)))
