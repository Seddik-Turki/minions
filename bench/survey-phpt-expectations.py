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

    def fixture_sections():
        # Process the corpus in batches so raw fixtures do not all reside in memory.
        for start in range(0, len(blobs), 256):
            batch = blobs[start:start + 256]
            stream = io.BytesIO(git("cat-file", "--batch", data=b"".join(oid + b"\n" for oid in batch)))
            for oid in batch:
                actual_oid, kind, size = stream.readline().split()
                if actual_oid != oid or kind != b"blob":
                    raise ValueError("Unexpected object from git cat-file")
                raw = stream.read(int(size))
                if stream.read(1) != b"\n":
                    raise ValueError("Incomplete object from git cat-file")
                yield re.split(rb"^--([A-Z_]+)--\r?$", raw, flags=re.M)

    modes = Counter()
    banners = Counter()
    diagnostics = Counter()
    diagnostic_line = re.compile(rb"^(Warning|Deprecated|Fatal error|Parse error|Notice):", re.M)
    files_with_diagnostic = 0
    files_with_banner = 0
    for sections in fixture_sections():
        outputs = [(name, body) for name, body in zip(sections[1::2], sections[2::2])
                   if name.startswith(b"EXPECT") and name != b"EXPECTHEADERS"]
        if len(outputs) != 1 or outputs[0][0] not in (b"EXPECT", b"EXPECTF", b"EXPECTREGEX"):
            continue
        name, body = outputs[0]
        modes[name.decode()] += 1
        categories = set(diagnostic_line.findall(body))
        diagnostics.update(category.decode() for category in sorted(categories))
        files_with_diagnostic += bool(categories)
        lines = set(body.splitlines())
        hits = [banner for banner in ("FAILURES!", "ERRORS!") if banner.encode() in lines]
        banners.update(hits)
        files_with_banner += bool(hits)
    return dict(commit=commit, phptFiles=len(blobs), inlineModes=dict(modes),
                filesWithEitherBanner=files_with_banner, filesByBanner=dict(banners),
                filesWithDiagnostic=files_with_diagnostic, filesByDiagnostic=dict(diagnostics))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("revision")
    args = parser.parse_args()
    print(json.dumps(survey(args.repo, args.revision), indent=2))
