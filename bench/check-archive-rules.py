"""Find single root attribute lines whose removal changes selected Git ZIP entries."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile


def inspect(repo, revision, paths):
    with tempfile.TemporaryDirectory() as temp:
        # Keep synthetic trees and index changes out of the source repository.
        clone = Path(temp) / "scratch"
        env = dict(os.environ, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                   GIT_ATTR_NOSYSTEM="1")
        subprocess.run(["git", "clone", "--quiet", "--no-checkout", "--shared", "--template=",
                        str(repo.resolve()), str(clone)], env=env, check=True)

        def git(*args, data=None):
            return subprocess.check_output(["git", "-C", str(clone), "-c",
                                            "core.attributesFile=" + os.devnull, *args], input=data, env=env)

        commit = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
        rules = git("show", commit + ":.gitattributes").splitlines(keepends=True)
        tracked = set(git("ls-tree", "-r", "--name-only", "-z", commit).split(b"\0"))
        if any(path.encode() not in tracked for path in paths):
            raise ValueError("All candidate paths must exist at the requested revision")

        archive_path = Path(temp) / "trial.zip"

        def membership(tree):
            git("archive", "-0", "--format=zip", "-o", str(archive_path), tree)
            with zipfile.ZipFile(archive_path) as archive:
                return set(paths).intersection(archive.namelist())

        baseline = membership(commit)
        changes = {path: [] for path in paths}
        git("read-tree", commit)
        for index, line in enumerate(rules):
            if not line.strip() or line.lstrip().startswith(b"#"):
                continue
            replacement = b"".join(rules[:index] + rules[index + 1:])
            blob = git("hash-object", "-w", "--stdin", data=replacement).decode().strip()
            git("update-index", "--cacheinfo", "100644," + blob + ",.gitattributes")
            tree = git("write-tree").decode().strip()
            for path in baseline ^ membership(tree):
                changes[path].append(index + 1)
        return {path: {"shipped": path in baseline, "membershipFlippedByRemovingLine": lines}
                for path, lines in changes.items()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("revision")
    parser.add_argument("paths", nargs="+")
    args = parser.parse_args()
    print(json.dumps(inspect(args.repo, args.revision, args.paths), indent=2))
