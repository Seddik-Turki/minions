"""Compare command spellings against two checksum-pinned npm dispatchers."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile


def unpack(archive, expected, destination):
    if hashlib.sha256(archive.read_bytes()).hexdigest() != expected:
        raise ValueError(f"Unexpected archive digest for {archive}")
    with tarfile.open(archive) as source:
        for member in source:
            if member.isfile():
                source.extract(member, destination, filter="data")


def isolated_env(root):
    env = {key: value for key, value in os.environ.items() if not key.lower().startswith("npm_config_")}
    env.update(npm_config_userconfig=str(root / "user.npmrc"), npm_config_globalconfig=str(root / "global.npmrc"),
               npm_config_cache=str(root / "cache"), npm_config_offline="true", npm_config_update_notifier="false")
    return env


def compare_local_bin(root):
    project = root / "project"
    nested = project / "src" / "widgets"
    nested.mkdir(parents=True)
    (project / "package.json").write_text('{"name":"example","version":"1.0.0"}', encoding="utf8")
    env = isolated_env(root)
    child = project / "packages" / "child"
    child_src = child / "src"
    child_src.mkdir(parents=True)
    (child / "package.json").write_text('{"name":"child","version":"1.0.0"}', encoding="utf8")
    def invoke(cwd, release, command, *flags):
        cli = root / release / "package" / "bin" / "npm-cli.js"
        return subprocess.run(["node", str(cli), command, *flags], cwd=cwd, env=env,
                              capture_output=True, text=True, timeout=30)

    for cwd, owner in ((project, project), (nested, project), (child_src, child)):
        expected = owner / "node_modules" / ".bin"
        old_bin = invoke(cwd, "old", "bin")
        new_bin = invoke(cwd, "new", "bin")
        prefix = invoke(cwd, "new", "prefix")
        candidate = Path(prefix.stdout.strip()) / "node_modules" / ".bin"
        if (old_bin.returncode != 0 or Path(old_bin.stdout.strip()) != expected or new_bin.returncode != 1
                or 'Unknown command: "bin"' not in new_bin.stdout + new_bin.stderr
                or prefix.returncode != 0 or candidate != expected):
            raise ValueError(f"Unexpected CLI results: {old_bin!r}, {new_bin!r}, {prefix!r}")
        print(f"{cwd.relative_to(project)}: old bin=0, new bin=1, prefix-derived path matches; "
              f"directory exists={candidate.is_dir()}")

    (project / "package.json").write_text(
        '{"name":"example","version":"1.0.0","workspaces":["packages/*"]}', encoding="utf8")
    for release, command, expected in (("old", "bin", project / "node_modules" / ".bin"),
                                       ("new", "prefix", project)):
        implicit = invoke(child_src, release, command)
        if implicit.returncode != 0 or Path(implicit.stdout.strip()) != expected:
            raise ValueError(f"Unexpected implicit workspace result: {implicit!r}")
        explicit = invoke(project, release, command, "--workspace", "child")
        if explicit.returncode != 1 or explicit.stdout.strip() or "ENOWORKSPACES" not in explicit.stderr:
            raise ValueError(f"Unexpected explicit workspace result: {explicit!r}")
        print(f"{release} {command}: implicit workspace uses project root; explicit workspace rejected")



def compare_global_bin(root):
    prefix = root / "isolated-prefix"
    env = isolated_env(root)
    env["npm_config_prefix"] = str(prefix)
    fixture = root / "bin-fixture"
    fixture.mkdir()
    (fixture / "package.json").write_text(
        '{"name":"minions-bin-probe","version":"1.0.0","bin":{"minions-bin-probe":"probe.js"}}', encoding="utf8")
    (fixture / "probe.js").write_bytes(b"#!/usr/bin/env node\nconsole.log('minions-global-ok')\n")

    def npm(release, *args):
        cli = root / release / "package" / "bin" / "npm-cli.js"
        return subprocess.check_output(["node", str(cli), *args], cwd=fixture, env=env, text=True, timeout=30).strip()

    npm("new", "pack", "--ignore-scripts", "--silent")
    npm("new", "install", "-g", "--ignore-scripts", "--no-audit", "--no-fund", str(fixture / "minions-bin-probe-1.0.0.tgz"))
    old_bin = Path(npm("old", "bin", "-g"))
    new_prefix = Path(npm("new", "prefix", "-g"))
    expected_bin = prefix if os.name == "nt" else prefix / "bin"
    if new_prefix != prefix or old_bin != expected_bin:
        raise ValueError(f"Unexpected global locations: {old_bin}, {new_prefix}")
    launcher = old_bin / ("minions-bin-probe.cmd" if os.name == "nt" else "minions-bin-probe")
    output = subprocess.check_output([str(launcher)], cwd=fixture, env=env, text=True, timeout=30).strip()
    if output != "minions-global-ok":
        raise ValueError(f"Unexpected executable output: {output}")
    print(f"Global launcher: {launcher.relative_to(prefix)}; verified output: {output}")


def compare(old, new, local_bin=False, global_bin=False):
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        unpack(old, "2667a1b8300f315d223e43c307fbe946eb8b97792af399424ef67ea9cb0a72f6", root / "old")
        unpack(new, "f69aa67502f6fc1fe330e4b454110d625205e95df557aef9779e1e813e0e1289", root / "new")
        script = """
const old = require('./old/package/lib/utils/cmd-list.js');
const current = require('./new/package/lib/utils/cmd-list.js');
const previous = require('./old/package/lib/npm.js').prototype;
const spellings = new Set([...old.allCommands, ...Object.keys(old.aliases),
  ...current.commands, ...Object.keys(current.aliases)]);
const candidates = new Set();
for (const spelling of spellings) {
  for (let length = 1; length <= spelling.length; length++) candidates.add(spelling.slice(0, length));
}
const counts = {same: 0, gained: 0, lost: 0, changed: 0, neither: 0};
for (const name of [...candidates].sort()) {
  const before = previous.deref(name);
  const after = current.deref(name);
  const group = before === after ? (before ? 'same' : 'neither') :
    before && after ? 'changed' : before ? 'lost' : 'gained';
  counts[group]++;
  if ((spellings.has(name) && before !== after) || group === 'changed') console.log(name, before ?? '-', after ?? '-');
}
console.log(JSON.stringify({explicit: spellings.size, candidates: candidates.size, counts}));
"""
        subprocess.run(["node", "-e", script], cwd=root, check=True)
        if local_bin:
            compare_local_bin(root)
        if global_bin:
            compare_global_bin(root)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("npm8", type=Path)
    parser.add_argument("npm11", type=Path)
    parser.add_argument("--local-bin", action="store_true", help="Also run the local bin migration probe")
    parser.add_argument("--global-bin", action="store_true", help="Install and invoke a synthetic CLI under a temporary prefix")
    args = parser.parse_args()
    compare(args.npm8, args.npm11, args.local_bin, args.global_bin)
