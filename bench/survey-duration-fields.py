"""Survey duration-related syntax in pandas 2.2.3 and replay the Python examples."""
import argparse
import ast
from collections import Counter
from datetime import timedelta
import hashlib
from pathlib import Path
import tarfile

DIGEST = "4f18ba62b61d7e192368b84517265a99b4d7ee8912f8708660fb4a366cc82667"


def survey(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != DIGEST:
        raise ValueError("Expected pandas 2.2.3 source archive")
    totals = Counter()
    with tarfile.open(path) as archive:
        for member in archive:
            if not (member.isfile() and member.name.startswith("pandas-2.2.3/pandas/")
                    and member.name.endswith(".py")):
                continue
            totals["files"] += 1
            module = ast.parse(archive.extractfile(member).read(), filename=member.name)
            for node in ast.walk(module):
                if isinstance(node, ast.Attribute) and node.attr == "seconds":
                    totals["seconds attributes"] += 1
                elif (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                      and node.func.attr == "total_seconds"):
                    totals["total_seconds calls"] += 1
    print(dict(totals))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    survey(parser.parse_args().archive)
    cases = [(timedelta(seconds=5), True), (timedelta(days=1), False),
             (timedelta(days=1, seconds=5), False), (timedelta(microseconds=-1), False)]
    for delta, expect_proposed_match in cases:
        original = (delta.days, delta.seconds, delta.microseconds)
        proposed = (delta.days, delta.total_seconds(), delta.microseconds)
        print(delta, original, proposed)
        if timedelta(days=original[0], seconds=original[1], microseconds=original[2]) != delta:
            raise ValueError(f"Original fields did not reconstruct {delta}")
        reconstructed = timedelta(days=proposed[0], seconds=proposed[1], microseconds=proposed[2])
        if (reconstructed == delta) != expect_proposed_match:
            raise ValueError(f"For {delta}, expected match={expect_proposed_match}, reconstructed {reconstructed}")
