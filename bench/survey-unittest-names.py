"""Audit literal unittest -k name ambiguity in a pinned CPython source inventory."""
import argparse
import ast
from collections import Counter
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import tokenize
import warnings


def survey(repo, revision):
    def git(*args, data=None):
        return subprocess.check_output(["git", "-C", str(repo), *args], input=data)

    commit = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
    files = []
    for entry in git("ls-tree", "-rz", commit, "--", "Lib/test").split(b"\0"):
        if entry.endswith(b".py"):
            meta, path = entry.split(b"\t", 1)
            if meta.startswith(b"100"):
                files.append((path.decode(), meta.split()[2]))
    ids = set()
    unparsed = 0
    for offset in range(0, len(files), 128):
        batch = files[offset:offset + 128]
        stream = io.BytesIO(git("cat-file", "--batch", data=b"".join(oid+b"\n" for _, oid in batch)))
        for path, oid in batch:
            found, kind, size = stream.readline().split()
            if found != oid or kind != b"blob":
                raise ValueError("Unexpected git object")
            raw = stream.read(int(size))
            if stream.read(1) != b"\n":
                raise ValueError("Incomplete git object")
            try:
                encoding, _ = tokenize.detect_encoding(io.BytesIO(raw).readline)
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", SyntaxWarning)
                    tree = ast.parse(raw.decode(encoding))
            except (SyntaxError, UnicodeError):
                unparsed += 1
                continue
            module = path[4:-3].replace("/", ".").removesuffix(".__init__")
            for cls in tree.body:
                if not isinstance(cls, ast.ClassDef):
                    continue
                direct_case = any(isinstance(base, ast.Name) and base.id == "TestCase"
                                  or isinstance(base, ast.Attribute) and isinstance(base.value, ast.Name)
                                  and base.value.id == "unittest" and base.attr == "TestCase" for base in cls.bases)
                if direct_case:
                    ids.update(f"{module}.{cls.name}.{method.name}" for method in cls.body
                               if isinstance(method, (ast.FunctionDef, ast.AsyncFunctionDef))
                               and method.name.startswith("test_"))
    counts = Counter(identifier.rsplit(".", 1)[1] for identifier in ids)
    sample = sorted(counts, key=lambda name: sha256(name.encode()).digest())[:200]
    matches = {name: sum(name in identifier for identifier in ids) for name in sample}
    return {"revision": commit, "sourceFiles": len(files), "unparsedFiles": unparsed,
            "candidateIds": len(ids), "distinctMethodNames": len(counts),
            "repeatedMethodNames": sum(n > 1 for n in counts.values()),
            "sampledNames": len(sample), "sampleMatchingMultipleIds": sum(n > 1 for n in matches.values()),
            "sampleMatchingAdditionalIdsBeyondExactName": sum(n > counts[k] for k, n in matches.items()),
            "mostMatchesInSample": [{"name": k, "exactNameIds": counts[k], "substringIds": matches[k]}
                                    for k in sorted(matches, key=lambda k: (-matches[k], k))[:5]]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("revision")
    args = parser.parse_args()
    print(json.dumps(survey(args.repo, args.revision), indent=2))
