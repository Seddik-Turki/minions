"""Replay pip candidate discovery against NumPy 2.1.3 release metadata offline."""
import argparse
import ast
from collections import Counter
import hashlib
from html import escape
import json
from pathlib import Path, PurePosixPath
from zipfile import ZipFile
import subprocess
import sys
import sysconfig
import venv
from tempfile import TemporaryDirectory

DIGEST = "93e1a7bb457620c288717a28f0e6283b0b0e31aa9f5cc1509173dcc85b8e4f29"


def survey(metadata, arm_log=None):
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
                capture = arm_log is not None and platform == "win_arm64" and policy == "binary only"
                if capture:
                    command.append("-vv")
                result = subprocess.run(command, capture_output=True, text=True)
                if capture:
                    lines = [line.strip().replace(page.parent.as_uri() + "/", "file:///fixture/")
                             for line in result.stdout.splitlines() if "Skipping link:" in line or "Found link " in line]
                    if not lines:
                        raise ValueError("No verbose pip link decisions found")
                    with arm_log.open("x", encoding="utf8") as output:
                        output.write("\n".join(lines) + "\n")
                if result.returncode == 0 and "2.1.3" in result.stdout:
                    outcome = "candidate"
                elif result.returncode == 1 and "No matching distribution found" in result.stderr:
                    outcome = "none"
                else:
                    raise RuntimeError(result.stderr or result.stdout)
                print(f"CPython {version} {abi} {platform} | {policy} | {outcome}")


def verify_wheel(wheel):
    expected_name = "numpy-2.1.3-cp312-cp312-win_amd64.whl"
    expected_digest = "0d30c543f02e84e92c4b1f415b7c6b5326cbe45ee7882b6b77db7195fb971e3a"
    if wheel.name != expected_name or hashlib.sha256(wheel.read_bytes()).hexdigest() != expected_digest:
        raise ValueError("Native wheel filename or SHA-256 differs from the published artifact")


def typing_inventory(wheel):
    verify_wheel(wheel)
    groups = {}
    tags = Counter()
    with ZipFile(wheel) as archive:
        for name in archive.namelist():
            member = PurePosixPath(name)
            if member.suffix not in {".py", ".pyi"}:
                continue
            scope = "testDirectory" if "tests" in member.parts[:-1] else "otherDirectory"
            counts = groups.setdefault(scope, {}).setdefault(member.suffix, {"files": 0, "directives": 0})
            tree = ast.parse(archive.read(name), filename=name, type_comments=True)
            counts["files"] += 1
            counts["directives"] += len(tree.type_ignores)
            tags.update(item.tag for item in tree.type_ignores)
    return {"python": sys.version.split()[0], "wheel": wheel.name, "groups": groups,
            "directiveTags": dict(sorted(tags.items()))}


def check_native_wheel(wheel):
    verify_wheel(wheel)
    if (sys.implementation.name, sys.version_info[:2], sysconfig.get_platform()) != ("cpython", (3, 12), "win-amd64"):
        raise SystemExit("The native smoke test requires CPython 3.12 for Windows x64")

    with TemporaryDirectory() as directory:
        venv.EnvBuilder(with_pip=False).create(directory)
        python = Path(directory) / "Scripts" / "python.exe"
        subprocess.run([sys.executable, "-I", "-m", "pip", "--isolated", "--disable-pip-version-check",
                        "--python", str(python), "install", "--no-index", "--no-deps",
                        str(wheel.resolve())], check=True)
        smoke = """
from pathlib import Path, PurePosixPath
from zipfile import ZipFile
import sys
import numpy as np
assert Path(np.__file__).resolve().is_relative_to(Path(sys.prefix).resolve())
assert np.__version__ == "2.1.3"
result = np.dot([1, 2, 3], [4, 5, 6])
assert result == 32
print(f"Isolated import: NumPy {np.__version__}; dot product: {result}")
"""
        subprocess.run([str(python), "-I", "-c", smoke], cwd=directory, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("metadata", nargs="?", type=Path, help="JSON from https://pypi.org/pypi/numpy/2.1.3/json")
    parser.add_argument("--native-wheel", type=Path, help="Verify, install and smoke-test the pinned Windows x64 wheel")
    parser.add_argument("--arm-log", type=Path, help="Write verbose link decisions for the ARM64 binary-only query")
    parser.add_argument("--typing-inventory", type=Path, metavar="WHEEL", help="Count suppression directives by file suffix and tests directory")
    args = parser.parse_args()
    if args.typing_inventory:
        if args.metadata or args.arm_log or args.native_wheel:
            parser.error("--typing-inventory is a standalone archive inspection")
        print(json.dumps(typing_inventory(args.typing_inventory), indent=2))
        raise SystemExit(0)
    if args.metadata is None:
        parser.error("release metadata is required for candidate discovery")
    survey(args.metadata, args.arm_log)
    if args.native_wheel:
        check_native_wheel(args.native_wheel)
