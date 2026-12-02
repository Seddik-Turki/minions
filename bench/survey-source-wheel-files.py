"""Compare published pure-Python wheel and source archive members without installing code."""
import hashlib
import io
import json
import tarfile
import urllib.request
import zipfile
from pathlib import PurePosixPath

RELEASES = {"packaging": "24.2", "idna": "3.10", "urllib3": "2.3.0", "certifi": "2024.12.14"}


def fetch(url):
    with urllib.request.urlopen(url, timeout=45) as response:
        return response.read()


def members(entry):
    blob = fetch(entry["url"])
    if hashlib.sha256(blob).hexdigest() != entry["digests"]["sha256"]:
        raise ValueError(f"Digest mismatch: {entry['filename']}")
    if entry["packagetype"] == "bdist_wheel":
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            return {f.filename for f in archive.infolist() if not f.is_dir()}
    with tarfile.open(fileobj=io.BytesIO(blob)) as archive:
        # sdists have an outer project-version directory.
        return {str(PurePosixPath(*PurePosixPath(f.name).parts[1:])) for f in archive if f.isfile()}


def compare(project, version):
    metadata = json.loads(fetch(f"https://pypi.org/pypi/{project}/{version}/json"))
    source, = [f for f in metadata["urls"] if f["packagetype"] == "sdist"]
    wheel, = [f for f in metadata["urls"] if f["filename"].endswith("-none-any.whl")]
    src, installed = members(source), members(wheel)
    tests = sorted(p for p in src if p.startswith(("test/", "tests/")))
    return {"project": project, "version": version, "source": source["filename"], "wheel": wheel["filename"],
            "sourceFiles": len(src), "wheelFiles": len(installed), "testDirectoryFilesInSource": len(tests),
            "testDirectoryFilesInWheel": sum(p.startswith(("test/", "tests/")) for p in installed),
            "sourceTestFiles": tests,
            "sourceMarker": sorted(p for p in src if p in {f"{project}/py.typed", f"src/{project}/py.typed"}),
            "wheelMarker": sorted(p for p in installed if p == f"{project}/py.typed")}


if __name__ == "__main__":
    print(json.dumps([compare(name, version) for name, version in RELEASES.items()], indent=2))
