"""Compare published pure-Python wheel and source archive members without installing code."""
import argparse
from email.parser import BytesParser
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
            return {f.filename: archive.read(f) for f in archive.infolist() if not f.is_dir()}
    with tarfile.open(fileobj=io.BytesIO(blob)) as archive:
        # sdists have an outer project-version directory.
        return {str(PurePosixPath(*PurePosixPath(f.name).parts[1:])): archive.extractfile(f).read()
                for f in archive if f.isfile()}


def compare_package_files(project, source, wheel):
    roots = [prefix for prefix in ("", "src/") if prefix + project + "/__init__.py" in source]
    if len(roots) != 1:
        raise ValueError(f"Expected one source package root for {project}, found {roots}")
    prefix = roots[0]
    files = {p[len(prefix):]: data for p, data in source.items() if p.startswith(prefix + project + "/")}
    installed = {p: data for p, data in wheel.items() if p.startswith(project + "/")}
    shared = files.keys() & installed.keys()
    changed = sorted(p for p in shared if files[p] != installed[p])
    return {"sourcePackageDirectory": prefix + project, "identical": len(shared) - len(changed),
            "changed": changed, "sourceOnly": sorted(files.keys() - installed.keys()),
            "wheelOnly": sorted(installed.keys() - files.keys())}


def compare(project, version, metadata_only=False):
    metadata = json.loads(fetch(f"https://pypi.org/pypi/{project}/{version}/json"))
    source, = [f for f in metadata["urls"] if f["packagetype"] == "sdist"]
    wheel, = [f for f in metadata["urls"] if f["filename"].endswith("-none-any.whl")]
    src, installed = members(source), members(wheel)
    if metadata_only:
        wheel_meta, = [p for p in installed if p.endswith(".dist-info/METADATA")]
        result = {"project": project, "version": version}
        for label, raw in (("source", src["PKG-INFO"]), ("wheel", installed[wheel_meta])):
            headers = BytesParser().parsebytes(raw, headersonly=True)
            result[label] = {"metadataVersion": headers["Metadata-Version"],
                             "requiresDist": headers.get_all("Requires-Dist", [])}
        return result
    tests = sorted(p for p in src if p.startswith(("test/", "tests/")))
    return {"project": project, "version": version, "source": source["filename"], "wheel": wheel["filename"],
            "sourceFiles": len(src), "wheelFiles": len(installed), "testDirectoryFilesInSource": len(tests),
            "testDirectoryFilesInWheel": sum(p.startswith(("test/", "tests/")) for p in installed),
            "sourceTestFiles": tests, "packageFiles": compare_package_files(project, src, installed),
            "sourceMarker": sorted(p for p in src if p in {f"{project}/py.typed", f"src/{project}/py.typed"}),
            "wheelMarker": sorted(p for p in installed if p == f"{project}/py.typed")}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dependencies", action="store_true", help="Compare dependency headers in six releases")
    mode.add_argument("--requests-history", action="store_true", help="Compare 17 consecutive Requests releases")
    args = parser.parse_args()
    if args.requests_history:
        from collections import Counter
        from packaging.requirements import Requirement

        versions = ("2.25.0 2.25.1 2.26.0 2.27.0 2.27.1 2.28.0 2.28.1 2.28.2 2.29.0 "
                    "2.30.0 2.31.0 2.32.0 2.32.1 2.32.2 2.32.3 2.32.4 2.32.5").split()
        results = [compare("requests", version, metadata_only=True) for version in versions]
        for row in results:
            source = row["source"]["requiresDist"]
            wheel = row["wheel"]["requiresDist"]
            row["sameHeaderList"] = source == wheel
            row["sameParsedRequirements"] = Counter(map(Requirement, source)) == Counter(map(Requirement, wheel))
    else:
        releases = RELEASES | {"requests": "2.28.2", "click": "8.1.7"} if args.dependencies else RELEASES
        results = [compare(name, version, args.dependencies) for name, version in releases.items()]
    print(json.dumps(results, indent=2))
