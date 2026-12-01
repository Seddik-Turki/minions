"""Compare endpoint and cumulative first-parent text churn on a pinned Minions range."""
import argparse
import subprocess
from pathlib import Path

TIP = "740d120c1c53aafd10457a4bde63c966a832a9c2"
DEPTH = 100


def stats(repo, command, revisions, rename_mode):
    raw = subprocess.check_output(["git", "-C", str(repo), command, "--numstat",
                                   "--no-ext-diff", "--no-textconv", "--diff-algorithm=myers",
                                   rename_mode, *revisions, "--"])
    additions = deletions = binary_rows = 0
    for line in raw.split(b"\n"):
        if not line:
            continue
        plus, minus, _ = line.split(b"\t", 2)
        if plus == minus == b"-":
            binary_rows += 1
        else:
            additions += int(plus)
            deletions += int(minus)
    return additions, deletions, binary_rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path, help="Minions checkout containing the pinned history")
    repo = parser.parse_args().repo
    base = f"{TIP}~{DEPTH}"
    for mode in ["--no-renames", "--find-renames=100%"]:
        for label, command, revs in [
            ("endpoints", "diff", [base, TIP]),
            ("first-parent steps", "log", ["--format=", "--first-parent", "--diff-merges=first-parent",
                                           f"{base}..{TIP}"]),
        ]:
            plus, minus, binaries = stats(repo, command, revs, mode)
            print(f"{label} | {mode} | added {plus} | removed {minus} | "
                  f"net {plus - minus} | binary rows {binaries}")


if __name__ == "__main__":
    main()
