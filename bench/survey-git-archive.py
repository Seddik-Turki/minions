"""Compare tracked blobs with Git ZIP membership and file-level export-ignore attributes."""
import argparse
from collections import Counter
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile


def survey(repo, revision):
    def git(*args, data=None):
        cmd = ["git", "-C", str(repo), "-c", "core.attributesFile=" + os.devnull, *args]
        return subprocess.check_output(cmd, input=data, env=dict(os.environ, GIT_ATTR_NOSYSTEM="1"))

    commit = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
    entries = git("ls-tree", "-r", "-z", commit).split(b"\0")
    blobs = []
    gitlinks = []
    for entry in filter(None, entries):
        metadata, name = entry.split(b"\t", 1)
        mode, kind, oid = metadata.split()
        if mode == b"160000":
            gitlinks.append((name.decode("utf8"), oid.decode("ascii")))
        elif kind == b"blob":
            blobs.append(name)
    attributes = git("check-attr", "--source=" + commit, "-z", "--stdin", "export-ignore",
                     data=b"".join(path + b"\0" for path in blobs)).split(b"\0")
    directly_excluded = {attributes[i].decode("utf8") for i in range(0, len(attributes) - 1, 3)
                         if attributes[i + 2] == b"set"}
    tracked = {name.decode("utf8") for name in blobs}
    with TemporaryDirectory() as temp:
        output = Path(temp) / "archive.zip"
        git("archive", "--format=zip", "-o", str(output), commit)
        with ZipFile(output) as archive:
            directories = {entry.filename for entry in archive.infolist() if entry.is_dir()}
            shipped = {entry.filename for entry in archive.infolist() if not entry.is_dir()}
    omitted = tracked - shipped
    missed = omitted - directly_excluded
    return {"commit": commit, "trackedBlobs": len(tracked), "shippedTrackedBlobs": len(shipped & tracked),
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
    args = parser.parse_args()
    print(json.dumps(survey(args.repo.resolve(), args.revision), indent=2))
