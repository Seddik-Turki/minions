"""Verify that two clean checkouts of a commit produce identical npm packages."""
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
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


def member_payloads(package_bytes):
    payloads = {}
    with tarfile.open(fileobj=BytesIO(package_bytes), mode="r:gz") as archive:
        for member in archive:
            if member.isfile():
                with archive.extractfile(member) as source:
                    digest = sha256()
                    for block in iter(lambda: source.read(65536), b""):
                        digest.update(block)
                payloads.setdefault(member.name, []).append(digest.digest())
    return payloads


def describe_mismatch(lf, crlf):
    left, right = member_payloads(lf), member_payloads(crlf)
    paths = sorted(path for path in left.keys() | right.keys() if left.get(path) != right.get(path))
    if not paths:
        return "Regular-file names and payloads agree. Check archive metadata, member order and compression."
    details = [f"Regular-file differences at {len(paths)} path(s):"]
    for path in paths[:20]:
        if path not in left:
            reason = "only in CRLF checkout"
        elif path not in right:
            reason = "only in LF checkout"
        elif len(left[path]) != len(right[path]):
            reason = "different occurrence count"
        else:
            reason = "different payload"
        details.append(f"  {path}: {reason}")
    if len(paths) > 20:
        details.append(f"  ... and {len(paths) - 20} more")
    return "\n".join(details)


if __name__ == "__main__":
    rev = sys.argv[1] if len(sys.argv) == 2 else "HEAD"
    commit = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options", rev + "^{commit}"],
                                     text=True).strip()
    with TemporaryDirectory() as temp:
        folder = Path(temp)
        lf = package(commit, "false", folder)
        crlf = package(commit, "true", folder)
        if lf != crlf:
            raise SystemExit(f"Package differs across core.autocrlf settings at {commit} ({len(lf)} vs {len(crlf)} bytes)\n"
                             + describe_mismatch(lf, crlf))
        print(f"Identical package across core.autocrlf settings at {commit} ({len(lf)} bytes)")
