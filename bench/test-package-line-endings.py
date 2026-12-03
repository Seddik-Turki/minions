"""Verify that two clean checkouts of a commit produce identical npm packages."""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


def package(revision, setting, directory):
    checkout = directory / setting
    subprocess.run(["git", "clone", "--quiet", "--local", "--no-checkout", ".", str(checkout)], check=True)
    subprocess.run(["git", "-c", "core.autocrlf=" + setting, "checkout", "--quiet", "--detach", revision],
                   cwd=checkout, check=True)
    npm = "npm.cmd" if os.name == "nt" else "npm"
    output = subprocess.check_output([npm, "pack", "--ignore-scripts", "--json", "--pack-destination",
                                      str(checkout.parent)], cwd=checkout)
    report, = json.loads(output)
    return (directory / report["filename"]).read_bytes()


if __name__ == "__main__":
    rev = sys.argv[1] if len(sys.argv) == 2 else "HEAD"
    commit = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options", rev + "^{commit}"],
                                     text=True).strip()
    with TemporaryDirectory() as temp:
        folder = Path(temp)
        lf = package(commit, "false", folder)
        crlf = package(commit, "true", folder)
        if lf != crlf:
            raise SystemExit(f"Package differs across core.autocrlf settings at {commit} ({len(lf)} vs {len(crlf)} bytes)")
        print(f"Identical package across core.autocrlf settings at {commit} ({len(lf)} bytes)")
