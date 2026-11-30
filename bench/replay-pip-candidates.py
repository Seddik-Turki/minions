"""Replay pip candidate discovery against NumPy 2.1.3 release metadata offline."""
import argparse
import hashlib
from html import escape
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

DIGEST = "93e1a7bb457620c288717a28f0e6283b0b0e31aa9f5cc1509173dcc85b8e4f29"


def survey(metadata):
    files = json.loads(metadata.read_bytes())["urls"]
    rows = sorted((f["filename"], f["requires_python"], f["yanked"]) for f in files)
    if hashlib.sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest() != DIGEST:
        raise ValueError("Release filename, Python requirement or yanked status differs from fixture")
    links = [f'<a href="{escape(name)}" data-requires-python="{escape(req)}">{escape(name)}</a>'
             for name, req, yanked in rows if not yanked]
    print(f"{len(rows)} release files: {sum(name.endswith('.whl') for name, _, _ in rows)} wheels")
    with TemporaryDirectory() as directory:
        page = Path(directory) / "links.html"
        page.write_text("\n".join(links), encoding="utf8")
        for version, abi, platform in [("3.12", "cp312", "win_amd64"), ("3.12", "cp312", "win_arm64"),
                                       ("3.9", "cp39", "win_amd64")]:
            for policy in ["binary only", "source only"]:
                flag = "--only-binary" if policy == "binary only" else "--no-binary"
                command = [sys.executable, "-m", "pip", "--isolated", "--disable-pip-version-check",
                           "index", "versions", "numpy", "--no-index", "--find-links", page.as_uri(),
                           "--implementation", "cp", "--python-version", version, "--abi", abi,
                           "--platform", platform, flag, ":all:"]
                result = subprocess.run(command, capture_output=True, text=True)
                if result.returncode == 0 and "2.1.3" in result.stdout:
                    outcome = "candidate"
                elif result.returncode == 1 and "No matching distribution found" in result.stderr:
                    outcome = "none"
                else:
                    raise RuntimeError(result.stderr or result.stdout)
                print(f"CPython {version} {abi} {platform} | {policy} | {outcome}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("metadata", type=Path, help="JSON from https://pypi.org/pypi/numpy/2.1.3/json")
    survey(parser.parse_args().metadata)
