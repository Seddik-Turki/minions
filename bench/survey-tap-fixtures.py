"""Compare top-level 'not ok' searches with a pinned Test::Harness TAP parser."""
import argparse
from pathlib import Path
import re
import subprocess

REVISION = "5203e1c023e18396a600a49e800d7f7d041f18e9"
# Only accept a complete, single print statement with a literal heredoc body.
FIXTURE = re.compile(r"print <<(\w+);?\n([^$@\\]*?)^\1;?\n?", re.MULTILINE)
PARSER = """local $/; my $tap = <STDIN>; my $p = TAP::Parser->new({tap => $tap});
1 while $p->next; print $p->has_problems ? "problem" : "clean";"""


def survey(root, perl):
    def git(*args):
        return subprocess.check_output(["git", "-C", root, *args])

    revision = git("rev-parse", "HEAD").decode().strip()
    if revision != REVISION or git("status", "--porcelain", "--", "lib"):
        raise SystemExit("Use a clean Test-Harness lib directory at " + REVISION)
    paths = git("ls-tree", "-r", "--name-only", REVISION, "t/sample-tests").decode().splitlines()
    compared = 0
    for path in paths:
        source = git("show", f"{REVISION}:{path}").decode("latin1")
        match = FIXTURE.fullmatch(source)
        if not match:
            continue
        tap = match[2]
        parsed = subprocess.check_output([perl, "-Ilib", "-MTAP::Parser", "-e", PARSER],
                                         cwd=root, input=tap.encode("latin1")).decode()
        found = bool(re.search(r"^not ok\b", tap, re.MULTILINE))
        if found != (parsed == "problem"):
            print(f"{path}: not ok={found}, parser={parsed}")
        compared += 1
    print(f"Compared {compared} literal fixtures from {len(paths)} tracked files.")


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("checkout", type=Path)
    args.add_argument("--perl", default="perl")
    options = args.parse_args()
    survey(options.checkout.resolve(), options.perl)
