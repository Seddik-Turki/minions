"""Audit public ignore templates and verify exception precedence with Git."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

REV = "5e329a286aeb62cf9f7ffa6cf8721c4c3caae5b4"


def replay(archive):
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != "2cdda76e9477934a2e29486ae928dc5c5ef344ae9b1a16e53ee7d587550f61fb":
        raise ValueError("Expected the pinned github/gitignore ZIP")
    with zipfile.ZipFile(archive) as bundle:
        names = [n for n in bundle.namelist() if n.startswith(f"gitignore-{REV}/")
                 and n.endswith(".gitignore") and n.rsplit("/", 1)[-1] != ".gitignore"]
        if not names:
            raise ValueError("Expected the pinned github/gitignore ZIP")
        counts = [sum(line.startswith("!") for line in bundle.read(n).decode("utf-8-sig").splitlines())
                  for n in names]
        print(len(names), "templates;", sum(bool(n) for n in counts), "with", sum(counts), "negation lines")
        rules = bundle.read(f"gitignore-{REV}/Node.gitignore")
    env = {k:v for k,v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
    with tempfile.TemporaryDirectory() as temp:
        def git(*args, data=None, binary=False):
            return subprocess.run(["git", "-c", "core.excludesFile=" + os.devnull, *args],
                                  cwd=temp, env=env, capture_output=True, input=data, text=not binary)
        git("init", "--quiet").check_returncode()
        Path(temp, ".gitignore").write_bytes(rules)
        cases = {".env.local": True, ".env.example": False, "src/.env.example": False,
                 "node_modules/pkg/.env.example": True, ".yarn/cache/pkg.zip": True,
                 ".yarn/patches/pkg.patch": False, "src/.yarn/cache/pkg.zip": False}
        for name, expected in cases.items():
            target = Path(temp, name)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.touch()
            status = git("check-ignore", "--no-index", "--quiet", "--", name)
            assert status.returncode == (0 if expected else 1), (name, status)
            reason = git("check-ignore", "--no-index", "--verbose", "--", name)
            print(name, "ignored" if expected else "visible", reason.stdout.strip() or "(no rule)")

        # A nested exception is effective only if Git traverses its directory.
        for directory in ("src", "node_modules/pkg"):
            Path(temp, directory, ".gitignore").write_text("!.env.local\n", encoding="ascii")
            name = directory + "/.env.local"
            Path(temp, name).touch()
            visible = directory == "src"
            assert git("check-ignore", "--no-index", "--quiet", "--", name).returncode == (1 if visible else 0)
            source = (directory + "/.gitignore") if visible else ".gitignore"
            pattern = "!.env.local" if visible else "node_modules/"
            detail = git("check-ignore", "--no-index", "--verbose", "-z", "--stdin", data=name.encode() + b"\0", binary=True)
            detail.check_returncode()
            origin, line, matched, pathname, terminator = detail.stdout.split(b"\0")
            assert (origin.decode(), matched.decode(), pathname.decode(), terminator) == (source, pattern, name, b"")
            assert line.isdigit()
            print(name, "visible" if visible else "ignored", source, line.decode(), pattern)

        # Stage only an empty synthetic fixture inside this disposable repository.
        git("add", "--force", "--", ".env.local").check_returncode()
        assert git("ls-files", "--error-unmatch", "--", ".env.local").returncode == 0
        assert git("check-ignore", "--quiet", "--", ".env.local").returncode == 1
        assert git("check-ignore", "--no-index", "--quiet", "--", ".env.local").returncode == 0

        # Input paths need not exist for this rule query. Each group has all four
        # outcomes below, including visible paths with and without a matching rule.
        records = []
        for i in range(256):
            directory = f"cafÃ© {i:03}"
            records.extend([
                (f"{directory}/.env.local", b".env.*"),
                (f"{directory}/.env.example", b"!.env.example"),
                (f"node_modules/{directory}/.env.example", b"node_modules/"),
                (f"{directory}/read me.txt", b""),
            ])
        payload = b"".join(name.encode("utf-8") + b"\0" for name, _ in records)
        batch = git("check-ignore", "--no-index", "--verbose", "--non-matching", "-z", "--stdin",
                    data=payload, binary=True)
        batch.check_returncode()
        fields = batch.stdout.split(b"\0")
        assert fields.pop() == b"" and len(fields) == 4 * len(records)
        for i, (name, expected_rule) in enumerate(records):
            source, line, pattern, actual_name = fields[4*i:4*i+4]
            assert actual_name == name.encode("utf-8") and pattern == expected_rule
            if pattern:
                assert source == b".gitignore" and line.isdigit()
            else:
                assert (source, line) == (b"", b"")
        print(len(records), "ordered path and pattern records verified; tracked-file distinction verified")


if __name__ == "__main__":
    replay(Path(sys.argv[1]))
