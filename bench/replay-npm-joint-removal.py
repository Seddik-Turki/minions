"""Replay the pinned Minions npm pack experiment from a repository clone."""
import json
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
COMMIT = "b20c2bdf5e10144ec370d3f8aa60f40940768d89"
FILES = ("bench/receipts/sqlite-foreign-key-violations.json", "bench/receipts/directory-provider-handoff.json")


def replay():
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not npm:
        raise SystemExit("npm is required for the package-size replay")
    version = subprocess.check_output([npm, "--version"], text=True).strip()
    receipt = json.loads((ROOT / "bench/receipts/npm-joint-removal.json").read_bytes())
    with tempfile.TemporaryDirectory() as tmp:
        scratch = Path(tmp)
        source = scratch / "source"
        snapshot = scratch / "source.zip"
        subprocess.run(["git", "archive", "--format=zip", "-o", snapshot, COMMIT], cwd=ROOT, check=True)
        with ZipFile(snapshot) as archive:
            archive.extractall(source)
        originals = {name: (source / name).read_bytes() for name in FILES}
        sizes = {}
        for label, omitted in [("baseline", ()), ("omitA", FILES[:1]), ("omitB", FILES[1:]),
                               ("omitBoth", FILES), ("repeatedBaseline", ())]:
            for name, data in originals.items():
                path = source / name
                if name in omitted:
                    path.unlink(missing_ok=True)
                else:
                    path.write_bytes(data)
            packed, = json.loads(subprocess.check_output(
                [npm, "pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", scratch],
                cwd=source))
            artifact = scratch / packed["filename"]
            with tarfile.open(artifact, "r:gz") as archive:
                members = set(archive.getnames())
            if label == "baseline":
                baseline_members = members
                if not all("package/" + name in members for name in FILES):
                    raise ValueError("baseline is missing a selected file")
            if members != baseline_members - {"package/" + name for name in omitted}:
                raise ValueError(f"{label}: unexpected package membership")
            sizes[label] = artifact.stat().st_size
    if sizes["baseline"] != sizes["repeatedBaseline"]:
        raise ValueError("baseline sizes differ across packs")
    baseline = sizes["baseline"]
    return {"commit": COMMIT, "npm": version, "bytes": sizes,
            "matchesRecordedSizes": sizes == receipt["bytes"],
            "sumOfSeparateSavings": 2 * baseline - sizes["omitA"] - sizes["omitB"],
            "jointSavings": baseline - sizes["omitBoth"]}


if __name__ == "__main__":
    print(json.dumps(replay(), indent=2))
