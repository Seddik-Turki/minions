"""Compare Git config reads with options observed by a local receiving repository."""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory


def replay(root):
    sender, receiver = root / "sender", root / "receiver.git"
    config = root / "global.config"
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=str(config), GIT_TERMINAL_PROMPT="0",
               GIT_AUTHOR_NAME="Fixture", GIT_AUTHOR_EMAIL="fixture@example.invalid",
               GIT_COMMITTER_NAME="Fixture", GIT_COMMITTER_EMAIL="fixture@example.invalid")

    def git(repo, *args):
        return subprocess.check_output(["git", "-C", str(repo), *args], env=env, text=True)

    git(root, "init", "-q", "--template=", str(sender))
    git(root, "init", "-q", "--bare", "--template=", str(receiver))
    git(receiver, "config", "receive.advertisePushOptions", "true")
    hook = receiver / "hooks" / "post-receive"
    hook.parent.mkdir(exist_ok=True)
    hook.write_bytes(b'#!/bin/sh\n: > observed\ni=0\nwhile test "$i" -lt "$GIT_PUSH_OPTION_COUNT"; do\n'
                     b'  printenv "GIT_PUSH_OPTION_$i" >> observed\n  i=$((i + 1))\ndone\n')
    hook.chmod(0o755)
    for value in ("channel=stable", "review=required"):
        git(sender, "config", "--global", "--add", "push.pushOption", value)
    results = []
    for reset in (False, True):
        if reset:
            git(sender, "config", "--unset-all", "push.pushOption")
            git(sender, "config", "--add", "push.pushOption", "")
        git(sender, "config", "--add", "push.pushOption", "team=release")
        scalar = git(sender, "config", "--get", "push.pushOption").splitlines()
        rows = git(sender, "config", "--get-all", "push.pushOption").splitlines()
        config_options = ["team=release"] if reset else ["channel=stable", "review=required", "team=release"]
        for cli_options in ([], ["pipeline=nightly", "review=manual"]):
            git(sender, "commit", "-q", "--allow-empty", "-m", "fixture")
            observation = receiver / "observed"
            observation.unlink(missing_ok=True)
            flags = ["--push-option=" + option for option in cli_options]
            git(sender, "push", "-q", *flags, receiver.as_uri(), "HEAD:refs/heads/fixture")
            observed = observation.read_text().splitlines()
            assert observed == (cli_options or config_options) and scalar == ["team=release"]
            results.append(dict(reset=reset, scalar=scalar, configured=rows,
                                commandLineOptions=cli_options, received=observed))
    return results


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        print(json.dumps(replay(Path(directory)), indent=2))
