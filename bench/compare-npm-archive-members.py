"""Compare regular-file content and inventory metadata in two pinned npm releases."""
import argparse
from hashlib import sha256
from pathlib import Path
import re
import tarfile
import subprocess
import tempfile


def inventory(path, expected):
    if sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f"Unexpected archive digest: {path}")
    rows = {}
    projected_html = {}
    with tarfile.open(path) as archive:
        for member in archive:
            if member.isfile():
                if member.name in rows:
                    raise ValueError(f"Duplicate regular-file member: {member.name}")
                content = archive.extractfile(member).read()
                rows[member.name] = (member.size, member.mode, sha256(content).digest())
                if member.name.startswith("package/docs/output/") and member.name.endswith(".html"):
                    heading = rb'(<h1 id="[^"\r\n]*)----1100">'
                    updated, heading_count = re.subn(heading, rb'\g<1>----1110">', content)
                    old_label = b'<span class="version">@11.0.0</span>'
                    if heading_count == 1 and updated.count(old_label) == 1:
                        projected_html[member.name] = sha256(updated.replace(
                            old_label, b'<span class="version">@11.1.0</span>')).digest()
    return rows, projected_html


def compare(old_inventory, new_inventory):
    before, projected_html = old_inventory
    after, _ = new_inventory
    shared = before.keys() & after.keys()
    changed = sorted(name for name in shared if before[name][2] != after[name][2])
    hidden = [name for name in changed if before[name][:2] == after[name][:2]]
    print(f"regular files: {len(before)} before, {len(after)} after; {len(shared)} shared paths")
    print(f"added: {len(after.keys()-before.keys())}; removed: {len(before.keys()-after.keys())}")
    print(f"shared paths with changed bytes: {len(changed)}; same size and mode among those: {len(hidden)}")
    html = [name for name in changed if name.startswith("package/docs/output/") and name.endswith(".html")]
    label_only = [name for name in html if projected_html.get(name) == after[name][2]]
    print(f"changed generated HTML: {len(html)}; reproduced by heading ID and label edits: {len(label_only)}")
    for name in sorted(set(html) - set(label_only)):
        print(f"HTML requiring further comparison: {name}")
    for name in hidden:
        print(f"{before[name][0]} bytes, mode {before[name][1]:o}: {name}")


def check_command_pages(path):
    with tempfile.TemporaryDirectory() as folder, tarfile.open(path) as archive:
        for member in archive:
            if member.isfile():
                archive.extract(member, folder, filter="data")
        script = """
const fs = require('node:fs');
const {commands, deref} = require('./lib/utils/cmd-list.js');
const pages = fs.readdirSync('docs/output/commands').filter(name => /^npm-.+\\.html$/.test(name))
  .map(name => name.slice(4, -5));
const missing = pages.filter(name => !deref(name));
const aliases = pages.filter(name => deref(name) && deref(name) !== name);
const withoutPage = commands.filter(name => !pages.includes(name));
console.log(JSON.stringify({version: require('./package.json').version, pages: pages.length,
  canonical: commands.length, missing, aliases, withoutPage, undeprecate: deref('undeprecate') ?? null}));
"""
        package = Path(folder) / "package"
        subprocess.run(["node", "-e", script], cwd=package, check=True)
        help_run = subprocess.run(["node", "bin/npm-cli.js", "undeprecate", "--usage", "--offline",
                                   "--userconfig", str(Path(folder) / "user.npmrc"),
                                   "--globalconfig", str(Path(folder) / "global.npmrc"),
                                   "--cache", str(Path(folder) / "cache")],
                                  cwd=package, capture_output=True, text=True, timeout=30)
        print(f"undeprecate --usage exit {help_run.returncode}: {help_run.stdout.strip()[:250]}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("npm_11_0_0", type=Path)
    parser.add_argument("npm_11_1_0", type=Path)
    parser.add_argument("--command-pages", action="store_true", help="Resolve every packaged command-page name")
    args = parser.parse_args()
    compare(inventory(args.npm_11_0_0, "f69aa67502f6fc1fe330e4b454110d625205e95df557aef9779e1e813e0e1289"),
            inventory(args.npm_11_1_0, "0f144846f78cc0eb230b0e228f736d5c06362e4ea867c72f059790568454abb7"))
    if args.command_pages:
        for path in (args.npm_11_0_0, args.npm_11_1_0):
            check_command_pages(path)
