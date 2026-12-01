"""Compare declared EOL policy, staged bytes and checkout bytes in an isolated repository."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile


def replay(archive):
    if hashlib.sha256(archive.read_bytes()).hexdigest() != "3e20501705faa4015f348418e9b17c540286b5662b51db80a01e5a48ebeb7563":
        raise ValueError("Expected the pinned gitattributes template archive")
    with zipfile.ZipFile(archive) as source:
        templates = [n for n in source.namelist() if n.endswith(".gitattributes")
                     and n.rsplit("/", 1)[-1] != ".gitattributes"]
        count = 0
        for name in templates:
            rules = source.read(name).decode("utf-8-sig").splitlines()
            count += any({"eol=lf", "eol=crlf"}.intersection(line.split()[1:])
                         for line in rules if not line.lstrip().startswith("#"))
        print(len(templates), "templates;", count, "contain explicit LF or CRLF settings")
        common = source.read(next(n for n in templates if n.endswith("/Common.gitattributes")))
    env = {k:v for k,v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_ATTR_NOSYSTEM="1")
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        def git(*args):
            return subprocess.run(["git", "-c", "core.autocrlf=false", "-c",
                                   "core.attributesFile=" + os.devnull, *args],
                                  cwd=root, env=env, check=True, capture_output=True).stdout
        git("init", "--quiet")
        (root / ".gitattributes").write_bytes(common)
        lf = b"one\ntwo\n"
        crlf = b"one\r\ntwo\r\n"
        for name, initial, expected in [("data.csv", lf, crlf), ("build.sh", crlf, lf)]:
            (root / name).write_bytes(initial)
            git("add", "--", name)
            assert git("show", ":" + name) == lf
            assert (root / name).read_bytes() == initial
            policy = git("check-attr", "eol", "--", name).decode().strip()
            before = git("ls-files", "--eol", "--", name).decode().strip()
            git("checkout-index", "--prefix=fresh/", "--", name)
            assert (root / "fresh" / name).read_bytes() == expected
            print(policy, "|", before, "| fresh checkout:", "CRLF" if expected == crlf else "LF")


if __name__ == "__main__":
    replay(Path(sys.argv[1]))
