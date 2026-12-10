"""Compare published pure-Python wheel and source archive members without installing code."""
import argparse
from email import policy
from email.parser import BytesParser
from email.utils import getaddresses
import gzip
import hashlib
import re
import io
import json
import sys
import tarfile
import urllib.parse
import urllib.request
import zipfile
from pathlib import PurePosixPath

RELEASES = {"packaging": "24.2", "idna": "3.10", "urllib3": "2.3.0", "certifi": "2024.12.14"}


def fetch(url):
    with urllib.request.urlopen(url, timeout=45) as response:
        data = response.read()
        if response.headers.get("Content-Encoding", "").lower() == "gzip":
            return gzip.decompress(data)
        return data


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


def wheel_contacts(files):
    raw, = [data for path, data in files.items() if path.endswith(".dist-info/METADATA")]
    return metadata_contacts(raw)


def metadata_contacts(raw):
    headers = BytesParser(policy=policy.default).parsebytes(raw, headersonly=True)
    result = {}
    for role in ("Author", "Maintainer"):
        values = headers.get_all(role + "-email", [])
        people = getaddresses([str(value) for value in values])
        result[role.lower()] = {"nameField": headers.get(role), "mailboxes": [
            {"displayName": name, "address": address} for name, address in people]}
    return result


def project_files(project):
    url = f"https://pypi.org/simple/{project}/"
    index = urllib.request.Request(url, headers={
        "Accept": "application/vnd.pypi.simple.v1+json", "Accept-Encoding": "gzip"})
    return url, json.loads(fetch(index))["files"]


def metadata_digest(wheel):
    metadata = wheel.get("core-metadata")
    digest = metadata.get("sha256") if isinstance(metadata, dict) else None
    if not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError(f"No metadata SHA-256 for {wheel['filename']}")
    return digest


def verified_sidecar(index_url, wheel):
    digest = metadata_digest(wheel)
    url = urllib.parse.urljoin(index_url, wheel["url"])
    raw = fetch(urllib.request.Request(url + ".metadata", headers={"Accept-Encoding": "gzip"}))
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"Metadata digest mismatch: {wheel['filename']}")
    return raw, digest


def sidecar_contacts(project, version):
    url, files = project_files(project)
    prefix = f"{project}-{version}-"
    candidates = [f for f in files
                  if f["filename"].startswith(prefix) and f["filename"].endswith("-none-any.whl")]
    if len(candidates) != 1:
        raise ValueError(f"Expected one pure wheel for {project} {version}, found {len(candidates)}")
    wheel = candidates[0]
    raw, digest = verified_sidecar(url, wheel)
    return {"project": project, "version": version, "wheelSha256": wheel["hashes"]["sha256"],
            "metadataSha256": digest, **metadata_contacts(raw)}


def wheel_dependencies(filename):
    project, separator, rest = filename.partition("-")
    if (not separator or not rest.endswith(".whl") or "/" in rest or "\\" in rest
            or not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9._]*[A-Za-z0-9])?", project)):
        raise ValueError("Expected an exact wheel filename")
    url, files = project_files(re.sub(r"[._]+", "-", project).lower())
    matches = [f for f in files if f["filename"] == filename]
    if len(matches) != 1:
        raise ValueError(f"Expected one listing for {filename}, found {len(matches)}")
    wheel = matches[0]
    raw, digest = verified_sidecar(url, wheel)
    headers = BytesParser().parsebytes(raw, headersonly=True)
    return {"project": headers["Name"], "version": headers["Version"], "filename": filename,
            "wheelSha256": wheel["hashes"]["sha256"], "metadataSha256": digest,
            "requiresDist": headers.get_all("Requires-Dist", [])}


def release_dependencies(project, version):
    if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?", project):
        raise ValueError("Expected a PyPI project name")
    project = re.sub(r"[-._]+", "-", project).lower()
    url, files = project_files(project)
    selected = {}
    for entry in files:
        name = entry["filename"]
        parts = name.split("-")
        if (not name.endswith(".whl") or len(parts) < 5 or parts[1] != version
                or re.sub(r"[-._]+", "-", parts[0]).lower() != project):
            continue
        if name in selected:
            raise ValueError(f"Duplicate wheel listing: {name}")
        selected[name] = entry
    if not selected:
        raise ValueError(f"No wheels for {project} with filename version {version}")
    by_digest = {}
    indices = {}
    assignments = []
    for name, wheel in sorted(selected.items()):
        digest = metadata_digest(wheel)
        if digest not in by_digest:
            raw, _ = verified_sidecar(url, wheel)
            headers = BytesParser().parsebytes(raw, headersonly=True)
            deps = tuple(headers.get_all("Requires-Dist", []))
            by_digest[digest] = indices.setdefault(deps, len(indices))
        assignments.append([name, by_digest[digest]])
    return [list(indices), assignments]


def compare(project, version, metadata_only=False, contacts_only=False):
    metadata = json.loads(fetch(f"https://pypi.org/pypi/{project}/{version}/json"))
    wheel, = [f for f in metadata["urls"] if f["filename"].endswith("-none-any.whl")]
    installed = members(wheel)
    if contacts_only:
        return {"project": project, "version": version, "wheelSha256": wheel["digests"]["sha256"],
                **wheel_contacts(installed)}
    source, = [f for f in metadata["urls"] if f["packagetype"] == "sdist"]
    src = members(source)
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
    mode.add_argument("--release-dependencies", nargs=2, metavar=("PROJECT", "VERSION"),
                      help="Return ordered dependency lists and indexed wheel filenames for one release")
    mode.add_argument("--wheel-dependencies", metavar="FILENAME", help="Read dependency declarations for an exact wheel")
    mode.add_argument("--sidecar-contacts", action="store_true", help="Read contacts from verified PyPI metadata sidecars")
    mode.add_argument("--contacts", action="store_true", help="Read declared author and maintainer fields in nine wheels")
    mode.add_argument("--dependencies", action="store_true", help="Compare dependency headers in six releases")
    mode.add_argument("--requests-history", action="store_true", help="Compare 17 consecutive Requests releases")
    args = parser.parse_args()
    if args.release_dependencies:
        try:
            packet = release_dependencies(*args.release_dependencies)
        except (ValueError, OSError) as exc:
            parser.exit(1, f"{exc}\n")
        body = json.dumps(packet, separators=(",", ":"), ensure_ascii=False) + "\n"
        sys.stdout.buffer.write(body.encode("utf-8"))
        parser.exit()
    if args.wheel_dependencies is not None:
        try:
            results = wheel_dependencies(args.wheel_dependencies)
        except (ValueError, OSError) as exc:
            parser.exit(1, f"{exc}\n")
    elif args.requests_history:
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
    elif args.contacts or args.sidecar_contacts:
        releases = RELEASES | {"requests": "2.32.3", "click": "8.1.8", "flask": "3.1.0",
                               "pytest": "8.3.4", "rich": "13.9.4"}
        if args.sidecar_contacts:
            results = [sidecar_contacts(name, version) for name, version in releases.items()]
        else:
            results = [compare(name, version, contacts_only=True) for name, version in releases.items()]
    else:
        releases = RELEASES | {"requests": "2.28.2", "click": "8.1.7"} if args.dependencies else RELEASES
        results = [compare(name, version, args.dependencies) for name, version in releases.items()]
    print(json.dumps(results, indent=2))
