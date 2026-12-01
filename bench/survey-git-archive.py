"""Compare tracked blobs with Git ZIP membership and file-level export-ignore attributes."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile


def zip_members(source, prefix, blob_ids=None, algorithm=None):
    changed = []
    with ZipFile(source) as archive:
        directories, shipped = set(), set()
        entries = archive.infolist()
        if prefix and not any(entry.filename.startswith(prefix) for entry in entries):
            raise ValueError(f"Archive has no entries under {prefix!r}")
        for entry in entries:
            if entry.filename.startswith(prefix):
                name = entry.filename[len(prefix):]
                if name:
                    if blob_ids is not None and not entry.is_dir() and name in blob_ids:
                        if name in shipped:
                            raise ValueError(f"Ambiguous duplicate member {name!r}")
                        digest = hashlib.new(algorithm)
                        digest.update(f"blob {entry.file_size}\0".encode("ascii"))
                        with archive.open(entry) as data:
                            for chunk in iter(lambda: data.read(1024 * 1024), b""):
                                digest.update(chunk)
                        if digest.hexdigest() != blob_ids[name]:
                            changed.append(name)
                    (directories if entry.is_dir() else shipped).add(name)
    return directories, shipped, changed


def survey(repo, revision, artifact=None, prefix="", compare_bytes=False):
    if prefix:
        if artifact is None:
            raise ValueError("An archive prefix requires a supplied ZIP")
        prefix = prefix.rstrip("/") + "/"

    def git(*args, data=None):
        cmd = ["git", "-C", str(repo), "-c", "core.attributesFile=" + os.devnull, *args]
        return subprocess.check_output(cmd, input=data, env=dict(os.environ, GIT_ATTR_NOSYSTEM="1"))

    commit = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
    entries = git("ls-tree", "-r", "-z", commit).split(b"\0")
    blobs = []
    blob_ids = {} if compare_bytes else None
    algorithm = git("rev-parse", "--show-object-format").decode().strip() if compare_bytes else None
    gitlinks = []
    for entry in filter(None, entries):
        metadata, name = entry.split(b"\t", 1)
        mode, kind, oid = metadata.split()
        if mode == b"160000":
            gitlinks.append((name.decode("utf8"), oid.decode("ascii")))
        elif kind == b"blob":
            blobs.append(name)
            if compare_bytes:
                blob_ids[name.decode("utf8")] = oid.decode("ascii")
    attributes = git("check-attr", "--source=" + commit, "-z", "--stdin", "export-ignore",
                     data=b"".join(path + b"\0" for path in blobs)).split(b"\0")
    directly_excluded = {attributes[i].decode("utf8") for i in range(0, len(attributes) - 1, 3)
                         if attributes[i + 2] == b"set"}
    tracked = {name.decode("utf8") for name in blobs}
    if artifact is None:
        with TemporaryDirectory() as temp:
            output = Path(temp) / "archive.zip"
            git("archive", "--format=zip", "-o", str(output), commit)
            directories, shipped, changed = zip_members(output, "", blob_ids, algorithm)
        evidence = {"source": "git-archive"}
    else:
        with Path(artifact).open("rb") as source:
            digest = hashlib.sha256()
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
            source.seek(0)
            directories, shipped, changed = zip_members(source, prefix, blob_ids, algorithm)
        evidence = {"source": "supplied-zip", "sha256": digest.hexdigest(), "prefix": prefix}
    if compare_bytes:
        evidence["byteComparison"] = {"compared": len(shipped & tracked), "different": len(changed),
                                      "differentExamples": sorted(changed)[:10]}
    omitted = tracked - shipped
    missed = omitted - directly_excluded
    extra = shipped - tracked
    # Vendored dependency paths have a known parent gitlink even though they are not parent blobs.
    gitlink_paths = {path for path, _ in gitlinks}
    outside_gitlinks = set()
    for name in extra:
        parts = name.split("/")
        if not any("/".join(parts[:i]) in gitlink_paths for i in range(1, len(parts))):
            outside_gitlinks.add(name)
    return {"archive": evidence, "commit": commit, "trackedBlobs": len(tracked), "shippedTrackedBlobs": len(shipped & tracked),
            "archiveFilePaths": len(shipped),
            "outsideParentBlobs": len(extra),
            "outsideParentBlobsAndGitlinks": len(outside_gitlinks),
            "outsideParentBlobsAndGitlinksExamples": sorted(outside_gitlinks)[:5],
            "gitlinks": [{"path": path, "pinnedCommit": oid, "directoryEntry": path + "/" in directories,
                          "archivedFiles": sum(name.startswith(path + "/") for name in shipped)}
                         for path, oid in gitlinks],
            "omitted": len(omitted), "fileAttributeSet": len(directly_excluded),
            "omittedWithoutFileAttributeSet": len(missed),
            "shippedWithFileAttributeSet": len(shipped & directly_excluded),
            "omittedByTopLevel": dict(sorted(Counter(path.split("/")[0] for path in omitted).items())),
            "missedExamples": sorted(missed)[:5]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("revision")
    parser.add_argument("--zip", dest="artifact", type=Path, help="inspect this ZIP instead of building one")
    parser.add_argument("--prefix", default="", help="directory prefix inside the supplied ZIP")
    parser.add_argument("--compare-bytes", action="store_true", help="compare shipped member contents to Git blob IDs")
    args = parser.parse_args()
    print(json.dumps(survey(args.repo.resolve(), args.revision, args.artifact, args.prefix, args.compare_bytes), indent=2))
