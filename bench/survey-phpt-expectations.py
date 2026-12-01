"""Count literal failure banners in unambiguous inline PHPT expectations at a Git revision."""
import argparse
from collections import Counter
import io
import json
from pathlib import Path
import re
import subprocess


def survey(repo, revision):
    def git(*args, data=None):
        return subprocess.check_output(["git", "-C", str(repo), *args], input=data)

    commit = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
    entries = git("ls-tree", "-rz", commit).split(b"\0")
    blobs = []
    for entry in entries:
        if entry.endswith(b".phpt"):
            metadata, path = entry.split(b"\t", 1)
            mode, kind, oid = metadata.split()
            if kind == b"blob" and mode.startswith(b"100"):
                blobs.append(oid)

    stream = io.BytesIO(git("cat-file", "--batch", data=b"".join(oid + b"\n" for oid in blobs)))
    modes = Counter()
    banners = Counter()
    files_with_banner = 0
    for oid in blobs:
        actual_oid, kind, size = stream.readline().split()
        if actual_oid != oid or kind != b"blob":
            raise ValueError("Unexpected object from git cat-file")
        sections = re.split(rb"^--([A-Z_]+)--\r?$", stream.read(int(size)), flags=re.M)
        if stream.read(1) != b"\n":
            raise ValueError("Incomplete object from git cat-file")
        outputs = [(name, body) for name, body in zip(sections[1::2], sections[2::2])
                   if name.startswith(b"EXPECT") and name != b"EXPECTHEADERS"]
        if len(outputs) != 1 or outputs[0][0] not in (b"EXPECT", b"EXPECTF", b"EXPECTREGEX"):
            continue
        name, body = outputs[0]
        modes[name.decode()] += 1
        lines = set(body.splitlines())
        hits = [banner for banner in ("FAILURES!", "ERRORS!") if banner.encode() in lines]
        banners.update(hits)
        files_with_banner += bool(hits)
    return dict(commit=commit, phptFiles=len(blobs), inlineModes=dict(modes),
                filesWithEitherBanner=files_with_banner, filesByBanner=dict(banners))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("revision")
    args = parser.parse_args()
    print(json.dumps(survey(args.repo, args.revision), indent=2))
