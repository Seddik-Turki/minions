"""Measure Python allocations during verification of DEFLATE-compressed wheel payloads."""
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


def build_inventory(path, members):
    payload = bytes((16 << 20) // members)
    assert len(payload) * members == 16 << 20
    checksum = base64.urlsafe_b64encode(hashlib.sha256(payload).digest()).decode().rstrip("=")
    manifest = []
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        for number in range(members):
            name = f"demo/data-{number:05d}"
            archive.writestr(name, payload)
            manifest.append(f"{name},sha256={checksum},{len(payload)}\n")
        archive.writestr("demo-1.dist-info/RECORD", "".join(manifest) + "demo-1.dist-info/RECORD,,\n")
    return hashlib.sha256(path.read_bytes()).hexdigest()


def measure(audit, path, digest, expected_count):
    tracemalloc.start()
    try:
        count = audit(path, (digest, None))
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    if count != expected_count:
        raise RuntimeError(f"Verified {count} payloads, expected {expected_count}")
    return peak


def study(verifier, inventory):
    audit = runpy.run_path(str(verifier))["audit"]
    print(f"Python {sys.version.split()[0]}", flush=True)
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "demo.whl"
        if inventory:
            for members in (1, 256, 16384):
                digest = build_inventory(path, members)
                peak = measure(audit, path, digest, members)
                print(f"16 MiB in {members} payloads, {path.stat().st_size} archive bytes, {peak} peak traced bytes")
            return
        for mib in (1, 16, 128):
            digest = build(path, mib, False)
            peak = measure(audit, path, digest, 1)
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
    parser.add_argument("--inventory", action="store_true", help="vary member count at a fixed 16 MiB total payload")
    args = parser.parse_args()
    study(args.verifier, args.inventory)
