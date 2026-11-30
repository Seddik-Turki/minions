"""Survey explicit rollback markers in commit messages through Git v2.46.0."""
import argparse
from collections import Counter
from pathlib import Path
import re
import subprocess

BASE = "786a3e4b8d754d2b14b1208b98eeb0a554ef19a8"
HEAD = "39bf06adf96da25b87c9aa7d35a32ef3683eb4a4"
TARGET = re.compile(rb"^This reverts commit ([0-9a-f]{40})\.$", re.MULTILINE)


TOKEN = re.compile(rb"^This reverts commit ([0-9a-f]{7,40})\b", re.MULTILINE)


def survey(repository):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repository), *args])

    if git("rev-parse", "--is-shallow-repository").strip() != b"false":
        raise SystemExit("A complete commit history is required.")
    interval = set(git("rev-list", BASE + ".." + HEAD).splitlines())
    history = set(git("rev-list", HEAD).splitlines())
    fields = git("log", "--no-notes", "--no-show-signature", "--no-decorate",
                 "-z", "--format=%H%x00%s%x00%b", HEAD).split(b"\0")
    if fields.pop() != b"" or set(fields[::3]) != history or len(fields) != 3 * len(history):
        raise ValueError("Unexpected commit log framing or coverage")

    def counts(population):
        categories = Counter()
        references = []
        token_mentions = []
        flexible_commits = overlapping_commits = 0
        for i in range(0, len(fields), 3):
            commit, subject, body = fields[i:i + 3]
            if commit in population:
                targets = TARGET.findall(body)
                categories[subject.startswith(b'Revert "'), bool(targets)] += 1
                references.extend(targets)
                tokens = TOKEN.findall(body)
                token_mentions.extend(tokens)
                flexible_commits += bool(tokens)
                overlapping_commits += bool(tokens) and subject.startswith(b'Revert "')
        return (len(population), categories[True, True], categories[True, False],
                categories[False, True], len(references), len(set(references)),
                sum(t in population for t in references), sum(t in history for t in references),
                len(token_mentions), sum(len(t) < 40 for t in token_mentions), flexible_commits, overlapping_commits)

    print("scope | commits | both markers | subject only | body only | target mentions | distinct targets | mentions in scope | mentions in history | flexible token mentions | abbreviated mentions | flexible commits | subject and flexible commits")
    for label, population in [("release interval", interval), ("all history", history)]:
        print(" | ".join(map(str, (label, *counts(population)))))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", type=Path, help="git/git clone with full history through v2.46.0")
    survey(parser.parse_args().repository)
