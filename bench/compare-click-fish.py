"""Run the same Click completion through Fish before the fix, at the fix and at release."""
import argparse
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

REVISIONS = {
    "before": "5b1aba82745cbde04c75e0bab995e5ddf0804196",
    "matching_fix": "b7e5fd4cc7de70280eccd39f2bb956df617e5519",
    "release_8_4_2": "b2e30a175449cfda909ee4fbf4a29a6a071cad53",
}
APP = r"""
from pathlib import Path
import click
assert Path(click.__file__).resolve().is_relative_to(Path(__file__).parent / "src")
from click.shell_completion import CompletionItem

def candidates(ctx, param, incomplete):
    return [CompletionItem("alpha", help="first\nsecond\tword"), CompletionItem("alpine")]

@click.command()
@click.argument("value", shell_complete=candidates)
def cli(value):
    pass

cli()
"""


def probe(repo, fish, revision):
    archive = subprocess.check_output(["git", "-C", str(repo), "archive", "--format=zip", revision, "src/click"])
    with TemporaryDirectory() as directory:
        root = Path(directory)
        with ZipFile(BytesIO(archive)) as zipped:
            zipped.extractall(root)
        cmd = root / "minions-demo"
        cmd.write_text(f"#!{sys.executable}\n" + APP, encoding="utf8")
        cmd.chmod(0o755)
        env = {**os.environ, "PATH": str(root) + os.pathsep + os.environ["PATH"],
               "PYTHONPATH": str(root / "src"), "HOME": str(root), "XDG_CONFIG_HOME": str(root)}
        source = subprocess.check_output([str(cmd)], env={**env, "_MINIONS_DEMO_COMPLETE": "fish_source"}, cwd=root)
        script = root / "completion.fish"
        script.write_bytes(source)
        process = subprocess.run([fish, "--no-config", "-c", 'source "$argv[1]"; complete -C "minions-demo al"',
                                  str(script)], cwd=root, env=env, capture_output=True, check=True, text=True)
        return {"lines": process.stdout.splitlines(), "exit_code": process.returncode,
                "stderr_lines": len(process.stderr.splitlines()), "first_error": next(iter(process.stderr.splitlines()), None)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("--fish", default="fish")
    args = parser.parse_args()
    print(json.dumps({label: probe(args.repo, args.fish, rev) for label, rev in REVISIONS.items()}, indent=2))
