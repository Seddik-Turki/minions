"""Replay pip prerelease downloads from synthetic local wheel mirrors."""
import argparse
import base64
import csv
import hashlib
import io
import os
import runpy
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

def make_wheel(mirror, version, tag='py3-none-any'):
    info = f"probe_pkg-{version}.dist-info"
    files = {info + "/METADATA": f"Metadata-Version: 2.1\nName: probe-pkg\nVersion: {version}\n\n".encode(),
             info + "/WHEEL": f"Wheel-Version: 1.0\nGenerator: study\nRoot-Is-Purelib: true\nTag: {tag}\n".encode()}
    record = io.StringIO()
    rows = csv.writer(record)
    for path, data in files.items():
        digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
        rows.writerow([path, "sha256=" + digest, len(data)])
    rows.writerow([info + "/RECORD", "", ""])
    with ZipFile(mirror / f"probe_pkg-{version}-{tag}.whl", "w") as z:
        for path, data in files.items():
            z.writestr(path, data)
        z.writestr(info + "/RECORD", record.getvalue())

PIP_MAIN = """
import runpy, sys
from pathlib import Path
wheel = Path(sys.argv.pop(1)).resolve()
sys.path.insert(0, str(wheel))
import pip
assert Path(pip.__file__).is_relative_to(wheel)
runpy.run_module("pip", run_name="__main__")
"""
def download(implementation, mirror, dest, platform, allow_pre):
    command = [sys.executable, "-I", "-B", "-c", PIP_MAIN, str(implementation),
               "--isolated", "--disable-pip-version-check", "download", "--no-input", "--no-index",
               "--no-cache-dir", "--no-deps", "--only-binary=:all:", "--find-links", str(mirror),
               "--dest", str(dest)]
    if platform:
        command.extend(["--platform", platform])
    if allow_pre:
        command.append("--pre")
    command.append("probe-pkg>=1.2.3")
    run = subprocess.run(command, capture_output=True, text=True, env={**os.environ, "PIP_CONFIG_FILE": os.devnull})
    saved = list(dest.glob("*.whl"))
    if run.returncode == 1 and not saved and "No matching distribution found" in run.stderr:
        return None
    if run.returncode or len(saved) != 1:
        raise ValueError(f"Unexpected download result ({run.returncode}, {saved}): {run.stderr}")
    wheel = saved[0]
    if wheel.read_bytes() != (mirror / wheel.name).read_bytes():
        raise ValueError(f"Downloaded bytes differ: {wheel.name}")
    return wheel.name


def replay(directory):
    pinned_wheel = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))["pinned_wheel"]
    implementations = {v: pinned_wheel(directory, v) for v in ("25.3", "26.0")}
    scenarios = [("no-final", None, None), ("universal-final", "py3-none-any", None),
                 ("windows-final", "py3-none-win_amd64", "win_amd64"),
                 ("windows-final", "py3-none-win_amd64", "manylinux2014_x86_64")]
    with tempfile.TemporaryDirectory() as tmp:
        for i, (inventory, final_tag, platform) in enumerate(scenarios):
            mirror = Path(tmp) / f"mirror-{i}"
            mirror.mkdir()
            for version in ("1.2", "1.5a1"):
                make_wheel(mirror, version)
            if final_tag:
                make_wheel(mirror, "1.4", final_tag)
            for release, implementation in implementations.items():
                for allow_pre in (False, True):
                    dest = Path(tmp) / f"dest-{i}-{release}-{allow_pre}"
                    actual = download(implementation, mirror, dest, platform, allow_pre)
                    if allow_pre:
                        expected = "probe_pkg-1.5a1-py3-none-any.whl"
                    elif final_tag and platform != "manylinux2014_x86_64":
                        expected = f"probe_pkg-1.4-{final_tag}.whl"
                    elif release == "26.0":
                        expected = "probe_pkg-1.5a1-py3-none-any.whl"
                    else:
                        expected = None
                    if actual != expected:
                        raise ValueError(f"{inventory} {platform} pip {release} pre={allow_pre}: expected {expected}, got {actual}")
                    print(inventory, platform or "host", release, "allow-pre" if allow_pre else "default", actual or "no match")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="directory containing the pinned pip 25.3 and 26.0 wheels")
    try:
        replay(parser.parse_args().directory)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"Could not replay downloads: {exc}\n")
