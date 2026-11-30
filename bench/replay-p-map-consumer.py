"""Replay the p-map runtime and type checks with Node and TypeScript 5.8.3 on PATH."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
from tempfile import TemporaryDirectory

NPM = "iriPEPIkoMYUy3F6f3wwSZAU93E0Eg6cHwIR6jzzOXWSy+SD/rOODEs74cVONHKSx2obXtuUoyidVEhISrisgQ=="
PMAP = "z4cYYMMdKHzw4O5UkWJImbZynVIo0lSGTXc7bzB1e/rrDqkgGUNysK/o4bTr+0+xKvvLoTyGqYC4Fgljy9qe1Q=="


def copy_package(archive, digest, prefix, destination):
    if hashlib.sha512(archive.read_bytes()).digest() != base64.b64decode(digest):
        raise ValueError(f"Unexpected archive digest: {archive}")
    with tarfile.open(archive) as bundle:
        for filename in ["package.json", "index.js", "index.d.ts"]:
            member = prefix + "/" + filename
            if member in bundle.getnames():
                (destination / filename).write_bytes(bundle.extractfile(member).read())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("npm_bundle", type=Path)
    parser.add_argument("p_map", type=Path)
    args = parser.parse_args()
    tsc = shutil.which("tsc.cmd") or shutil.which("tsc")
    if not tsc or subprocess.check_output([tsc, "--version"], text=True).strip() != "Version 5.8.3":
        parser.error("run with TypeScript 5.8.3 on PATH")
    cases = [
        ("standalone", args.p_map, PMAP, "package"),
        ("bundled", args.npm_bundle, NPM, "package/node_modules/cacache/node_modules/p-map"),
    ]
    for label, archive, digest, prefix in cases:
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            package = root / "node_modules" / "p-map"
            package.mkdir(parents=True)
            copy_package(archive, digest, prefix, package)
            expr = "await pMap([2, 3], n => n * 2)"
            header = "import pMap from 'p-map';\n"
            (root / "run.mjs").write_text(header + f"console.log(JSON.stringify({expr}));")
            result = subprocess.check_output(["node", "run.mjs"], cwd=root, text=True)
            if json.loads(result) != [4, 6]:
                raise ValueError(result)
            print(label, "runtime", result.strip())
            for kind in ["number", "string"]:
                (root / "check.mts").write_text(header + f"const result: {kind}[] = {expr};")
                proc = subprocess.run([tsc, "--strict", "--noEmit", "--module", "NodeNext",
                                       "--target", "ES2022", "check.mts"], cwd=root,
                                      capture_output=True, text=True)
                print(label, kind, proc.returncode, proc.stdout.strip())
                expected = "TS7016" if label == "bundled" else ("TS2322" if kind == "string" else None)
                if expected:
                    if proc.returncode == 0 or expected not in proc.stdout:
                        raise ValueError(proc.stdout + proc.stderr)
                elif proc.returncode:
                    raise ValueError(proc.stdout + proc.stderr)


if __name__ == "__main__":
    main()
