"""Count raw and mailmapped Git author pairs without emitting identities."""
import argparse
from pathlib import Path
import subprocess

BASE = "786a3e4b8d754d2b14b1208b98eeb0a554ef19a8"
HEAD = "39bf06adf96da25b87c9aa7d35a32ef3683eb4a4"


def survey(repo):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args])

    if git("rev-parse", "--is-shallow-repository").strip() != b"false":
        raise SystemExit("A complete commit history is required.")
    if git("rev-parse", "--is-bare-repository").strip() != b"true":
        raise SystemExit("Use a bare repository to exclude working-tree mailmap entries.")
    for label, revision in [("release interval", BASE + ".." + HEAD), ("all history through release", HEAD)]:
        output = git("-c", "mailmap.blob=" + HEAD + ":.mailmap", "-c", "mailmap.file=",
                     "log", "--no-notes", "--no-show-signature", "--no-decorate", "-z",
                     "--format=%an%x00%ae%x00%aN%x00%aE", revision)
        fields = output.split(b"\0")
        assert fields.pop() == b"" and len(fields) % 4 == 0
        raw, mapped = set(), set()
        changed = 0
        for i in range(0, len(fields), 4):
            before, after = tuple(fields[i:i + 2]), tuple(fields[i + 2:i + 4])
            raw.add(before)
            mapped.add(after)
            changed += before != after
        commits = int(git("rev-list", "--count", revision))
        assert len(fields) == commits * 4
        print(f"{label}: {commits} commits, {len(raw)} raw author pairs, "
              f"{len(mapped)} mapped author pairs, {changed} commits with a changed pair")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path, help="Bare git/git clone with full commit history through v2.46.0")
    survey(parser.parse_args().repo)
