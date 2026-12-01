"""Replay npm's nested ignore behavior and exercise the installed asset reader offline."""
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

NPM = shutil.which("npm.cmd") or shutil.which("npm")
NAME = "minions-template-fixture"
READER = """const fs = require('node:fs');
module.exports = () => fs.readFileSync(require.resolve('./greeting.txt'), 'utf8');
"""


def run(*args, cwd):
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


def replay():
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        package = root / "publisher"
        dist = package / "dist"
        dist.mkdir(parents=True)
        manifest = {"name": NAME, "version": "1.0.0", "main": "dist/index.cjs", "files": ["dist"]}
        (package / "package.json").write_text(json.dumps(manifest))
        (dist / "index.cjs").write_text(READER)
        (dist / "greeting.txt").write_text("hello")
        ignore = dist / ".npmignore"
        ignore.write_text("greeting.txt\n")
        run("git", "init", "-q", cwd=package)
        run("git", "add", "--", ".", cwd=package)
        print("Tracked files:", run("git", "ls-files", cwd=package).splitlines())
        print('Publisher reader:', run("node", "-p", "require('./')()", cwd=package))
        for variant in ("nested ignore", "removed rule"):
            if variant == "removed rule":
                ignore.write_text("")
            consumer = root / variant
            consumer.mkdir()
            (consumer / "package.json").write_text('{"private":true}')
            packed, = json.loads(run(NPM, "pack", "--json", "--offline", "--ignore-scripts",
                                     "--pack-destination", str(consumer), cwd=package))
            paths = sorted(f["path"] for f in packed["files"])
            run(NPM, "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
                str(consumer / packed["filename"]), cwd=consumer)
            imported = run("node", "-p", f"typeof require('{NAME}')", cwd=consumer)
            call = f"const read = require('{NAME}'); try {{ console.log(read()) }} catch (e) {{ console.log(e.code) }}"
            outcome = run("node", "-e", call, cwd=consumer)
            print(variant, "| packed:", ", ".join(paths), "| import:", imported, "| reader:", outcome)
            expected = ["dist/index.cjs", "package.json"]
            if variant == "removed rule":
                expected.insert(0, "dist/greeting.txt")
            if paths != expected or imported != "function":
                raise ValueError(f"{variant}: unexpected package contents {paths} or export type {imported}")
            expected_outcome = "MODULE_NOT_FOUND" if variant == "nested ignore" else "hello"
            if outcome != expected_outcome:
                raise ValueError(f"{variant}: expected reader result {expected_outcome!r}, got {outcome!r}")


if __name__ == "__main__":
    replay()
