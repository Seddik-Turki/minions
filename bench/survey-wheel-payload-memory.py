"""Measure Python allocations during verification of one growing DEFLATE member."""
import argparse
import base64
import hashlib
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import tracemalloc
from zipfile import ZIP_DEFLATED, ZipFile


def build(path, mib, change_tail):
    chunk = bytes(1 << 20)
    expected = hashlib.sha256()
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        with archive.open("demo/data", "w") as payload:
            for index in range(mib):
                expected.update(chunk)
                payload.write(chunk[:-1] + b"x" if change_tail and index == mib - 1 else chunk)
        encoded = base64.urlsafe_b64encode(expected.digest()).decode().rstrip("=")
        archive.writestr("demo-1.dist-info/RECORD",
                         f"demo/data,sha256={encoded},{mib * len(chunk)}\ndemo-1.dist-info/RECORD,,\n")
    return hashlib.sha256(path.read_bytes()).hexdigest()


def study(verifier):
    audit = runpy.run_path(str(verifier))["audit"]
    print(f"Python {sys.version.split()[0]}", flush=True)
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "demo.whl"
        for mib in (1, 16, 128):
            digest = build(path, mib, False)
            tracemalloc.start()
            try:
                audit(path, (digest, None))
                peak = tracemalloc.get_traced_memory()[1]
            finally:
                tracemalloc.stop()
            print(f"{mib} MiB payload, {path.stat().st_size} archive bytes, {peak} peak traced bytes")
        digest = build(path, mib, True)
        result = subprocess.run([sys.executable, str(verifier), str(path), "--expected-sha256", digest],
                                capture_output=True, text=True)
        if result.returncode != 2 or "Original payload differs: demo/data" not in result.stderr:
            raise RuntimeError(f"Unexpected tail mutation result: {result.returncode} {result.stderr}")
        print("One changed final byte rejected against the original member digest.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verifier", type=Path, default=Path(__file__).with_name("check-wheel-records.py"))
    study(parser.parse_args().verifier)
