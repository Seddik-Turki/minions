"""Group stable patch IDs in a pinned Click history and check release containment."""
from collections import defaultdict
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryFile

TIPS = ["08b803cf32ceb2ae6a772c62d5da42757a897d44", "25b998df062b240c95e3686c93c729f28ab11a3d"]
RELEASE = "b2e30a175449cfda909ee4fbf4a29a6a071cad53"  # Click 8.4.2
FIX = "c3535905c77a29afc84861b29d3ad366ce5451bd"


def survey(repo):
    git = ["git", "-C", str(repo)]
    if subprocess.check_output([*git, "rev-parse", "--is-shallow-repository"]).strip() != b"false":
        raise ValueError("a complete Click history is required")
    revisions = set(subprocess.check_output([*git, "rev-list", "--no-merges", *TIPS], text=True).splitlines())
    with TemporaryFile() as patches:
        subprocess.run([*git, "log", "--no-merges", "--no-renames", "--no-ext-diff", "--no-textconv",
                        "--no-color", "--format=commit %H", "-p", *TIPS], stdout=patches, check=True)
        patches.seek(0)
        rows = subprocess.check_output([*git, "patch-id", "--stable"], stdin=patches, text=True)
    groups = defaultdict(list)
    measured = set()
    for line in rows.splitlines():
        patch, revision = line.split()
        groups[patch].append(revision)
        measured.add(revision)
    matches, = (members for members in groups.values() if FIX in members)
    ancestry = {}
    for revision in sorted(matches):
        check = subprocess.run([*git, "merge-base", "--is-ancestor", revision, RELEASE])
        if check.returncode not in {0, 1}:
            check.check_returncode()
        ancestry[revision] = check.returncode == 0
    repeated = [members for members in groups.values() if len(members) > 1]
    return {"non_merge_commits": len(revisions), "commits_with_patch_id": len(measured),
            "without_patch_id": sorted(revisions - measured), "repeated_groups": len(repeated),
            "commits_in_repeated_groups": sum(map(len, repeated)), "in_release_ancestry": ancestry}


if __name__ == "__main__":
    print(json.dumps(survey(Path(sys.argv[1])), indent=2))
