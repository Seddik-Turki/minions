"""Generate a disposable backport history and compare Git's patch and tree checks."""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

with TemporaryDirectory() as scratch:
    root = Path(scratch)
    env = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
           "GIT_AUTHOR_DATE": "2020-01-01T00:00:00Z", "GIT_COMMITTER_DATE": "2020-01-01T00:00:00Z"}

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=root, env=env, text=True).strip()

    def commit(file, value, subject):
        (root / file).write_bytes((value + "\n").encode())
        git("add", file)
        git("commit", "-qm", subject)
        return git("rev-parse", "HEAD")

    git("init", "-q", "-b", "topic", "--template=")
    git("config", "user.name", "Fixture")
    git("config", "user.email", "fixture@example.invalid")
    base = commit("README", "fixture", "base")
    git("branch", "release", base)
    first = commit("cache.txt", "on", "Enable feature")
    second = commit("queue.txt", "on", "Enable feature")
    third = commit("index.txt", "on", "Index feature")
    git("switch", "-q", "release")
    commit("notes.txt", "release", "Release notes")
    git("cherry-pick", first)
    git("cherry-pick", third)
    git("revert", "--no-edit", "HEAD")
    history = {branch: git("log", "--reverse", "--format=%h %s", "--name-status", base+".."+branch)
               for branch in ("topic", "release")}
    marks = {sha: mark for mark, sha in (line.split() for line in git("cherry", "release", "topic").splitlines())}
    assert [marks[sha] for sha in (first, second, third)] == ["-", "+", "-"]
    tip = git("ls-tree", "--name-only", "release").splitlines()
    assert set(tip) == {"README", "cache.txt", "notes.txt"}
    print(json.dumps({"history": history, "gitCherry": git("cherry", "-v", "release", "topic"),
                      "releaseTip": tip}, indent=2))

