"""Replay Git rename accounting with control characters in legal Git tree names."""
import argparse
from collections import Counter
import json
import subprocess
from tempfile import TemporaryDirectory


def git(repo, *args, data=b""):
    return subprocess.check_output(["git", "-C", repo, *args], input=data)


def make_tree(repo, files):
    # All entries are blobs. Sort by raw pathname bytes for a canonical tree.
    records = [b"100644 blob " + oid + b"\t" + name + b"\0" for name, oid in sorted(files.items())]
    return git(repo, "mktree", "-z", data=b"".join(records)).decode().strip()


def inventory(data):
    fields = iter(data.removesuffix(b"\0").split(b"\0"))
    for status in fields:
        old = next(fields).decode("utf8")
        paths = [old, next(fields).decode("utf8")] if status.startswith((b"R", b"C")) else [old]
        yield status.decode(), paths


def compare_releases(repo):
    commits = ("786a3e4b8d754d2b14b1208b98eeb0a554ef19a8", "39bf06adf96da25b87c9aa7d35a32ef3683eb4a4")
    sizes = [git(repo, "ls-tree", "-r", "-z", "--name-only", commit).count(b"\0") for commit in commits]
    print("Git v2.45.0 to v2.46.0 tree entries", *sizes)
    for mode in ("--no-renames", "--find-renames=100%", "--find-renames=96%", "--find-renames=95%", "--find-renames=50%"):
        rows = list(inventory(git(repo, "diff-tree", "-r", "--no-commit-id", "--name-status", "-z",
                                  "-l0", mode, *commits)))
        counts = Counter(status[0] for status, _ in rows)
        paths = {path for _, names in rows for path in names}
        print(mode, "counts", dict(sorted(counts.items())), "records", len(rows), "paths", len(paths))
        if counts["A"] - counts["D"] != sizes[1] - sizes[0]:
            raise ValueError(f"{mode}: added and deleted paths do not explain the tree size change")
        edited = [(status, names) for status, names in rows if status.startswith("R") and status != "R100"]
        if edited:
            print("first edited rename", json.dumps(edited[0]))


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--git-releases", metavar="REPO", help="Compare pinned Git v2.45.0 and v2.46.0 commits in REPO.")
args = parser.parse_args()
if args.git_releases:
    compare_releases(args.git_releases)
    raise SystemExit(0)


with TemporaryDirectory() as repo:
    git(repo, "init", "--bare", "--quiet")
    def blob(body):
        return git(repo, "hash-object", "-w", "--stdin", data=body.encode()).strip()

    # Reuse a single unchanged blob; changed entries have distinct identities.
    unchanged = blob("unchanged")
    base = {f"stable-{i:04}.txt".encode(): unchanged for i in range(512)}
    head = base.copy()
    for i in range(32):
        oid = blob(f"rename {i}\n")
        src = f"old-{i}.txt" if i else "old\tname.txt"
        dst = f"new-{i}.txt" if i else "caf\u00e9\nname.txt"
        base[src.encode()] = head[dst.encode()] = oid
    for i in range(10):
        name = f"modify-{i}.txt".encode()
        base[name], head[name] = blob(f"before {i}"), blob(f"after {i}")
    for i in range(7):
        base[f"delete-{i}.txt".encode()] = blob(f"deleted {i}")
    for i in range(5):
        head[f"add-{i}.txt".encode()] = blob(f"added {i}")

    trees = [make_tree(repo, entries) for entries in [base, head]]
    for mode in ["--find-renames=100%", "--no-renames"]:
        data = git(repo, "diff-tree", "--no-commit-id", "--name-status", "-z", mode, *trees)
        rows = list(inventory(data))
        counts = Counter(code for code, paths in rows)
        print(mode, "statuses", dict(sorted(counts.items())), "records", len(rows),
              "distinct pathnames", len({path for _, paths in rows for path in paths}))
        if mode.startswith("--find"):
            special = ("R100", ["old\tname.txt", "caf\u00e9\nname.txt"])
            if special not in rows:
                raise ValueError("Rename with embedded tab and newline was lost")
            print("special record", json.dumps(special))
            expected = {"R100": 32, "M": 10, "A": 5, "D": 7}
        else:
            expected = {"M": 10, "A": 37, "D": 39}
        if counts != expected:
            raise ValueError(f"{mode}: expected {expected}, got {dict(counts)}")
    print("tracked paths", len(base), "->", len(head))
