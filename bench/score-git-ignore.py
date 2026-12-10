"""Replay ignore diagnostics in a disposable repository with an isolated Git config."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

receipt = json.loads((Path(__file__).parent / "receipts/git-ignore.json").read_text(encoding="utf-8"))
fixture = receipt["fixture"]
with tempfile.TemporaryDirectory() as scratch:
    root = Path(scratch) / "repo"
    root.mkdir()
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, HOME=scratch, XDG_CONFIG_HOME=scratch)

    def git(*args, check=True):
        return subprocess.run(["git", *args], cwd=root, env=env, capture_output=True,
                              encoding="utf-8", check=check)

    git("init", "--quiet")
    for name, body in fixture["rules"].items():
        p = root / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body, encoding="utf-8")
    for name in fixture["paths"]:
        p = root / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.touch()
    git("add", "--force", "--", *fixture["tracked"])
    results = {}
    for name in fixture["paths"]:
        status = git("check-ignore", "--quiet", "--", name, check=False)
        if status.returncode not in (0, 1):
            raise RuntimeError(status.stderr)
        rule = git("check-ignore", "--verbose", "--", name, check=False)
        if rule.returncode not in (0, 1):
            raise RuntimeError(rule.stderr)
        results[name] = {"ignored": status.returncode == 0, "rule": rule.stdout.strip()}
if "--oracle" in sys.argv:
    print(json.dumps(results))
else:
    if results != receipt["gitResults"]:
        raise ValueError("Git produced different ignore diagnostics")
    print(f"{len(results)} paths reproduced")

