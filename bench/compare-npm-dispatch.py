"""Compare command spellings against two checksum-pinned npm dispatchers."""
import argparse
import hashlib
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


def compare(old, new):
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("npm8", type=Path)
    parser.add_argument("npm11", type=Path)
    args = parser.parse_args()
    compare(args.npm8, args.npm11)
