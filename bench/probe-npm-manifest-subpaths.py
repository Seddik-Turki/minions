"""Probe CommonJS package.json lookups without loading dependency code."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile


def probe(tarball, evidence=False):
    if sha256(tarball.read_bytes()).hexdigest() != "f69aa67502f6fc1fe330e4b454110d625205e95df557aef9779e1e813e0e1289":
        raise ValueError("Expected the npm 11.0.0 registry archive")
    pattern = re.compile(r"package/(?:node_modules/(?:@[^/]+/)?[^/]+/)+package\.json")
    with tempfile.TemporaryDirectory() as directory, tarfile.open(tarball) as archive:
        manifests = []
        for member in archive:
            if member.isfile():
                archive.extract(member, directory, filter="data")
                if pattern.fullmatch(member.name):
                    manifests.append(member.name)
        script = """
const {createRequire} = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
for (const manifest of JSON.parse(fs.readFileSync(0, 'utf8'))) {
  const parent = manifest.lastIndexOf('/node_modules/');
  const declared = JSON.parse(fs.readFileSync(manifest)).name;
  const installed = manifest.slice(parent + '/node_modules/'.length, -'/package.json'.length);
  const caller = createRequire(path.resolve(manifest.slice(0, parent), 'probe.cjs'));
  function lookup(name) {
    try {
      const target = caller.resolve(name + '/package.json');
      return target === path.resolve(manifest) ? 'exact' : 'other target';
    } catch (error) {
      return error.code;
    }
  }
  // Start at the CommonJS entry without importing it, then try the nearest manifest.
  function nearestManifest() {
    let entry;
    try {
      entry = caller.resolve(installed);
    } catch (error) {
      return error.code;
    }
    if (!path.isAbsolute(entry)) return 'builtin';
    let directory = path.dirname(entry);
    while (true) {
      const candidate = path.join(directory, 'package.json');
      if (fs.existsSync(candidate)) return path.relative(process.cwd(), candidate).split(path.sep).join('/');
      const parent = path.dirname(directory);
      if (parent === directory) return 'absent';
      directory = parent;
    }
  }
  const byPath = lookup(installed);
  const nearest = byPath === 'ERR_PACKAGE_PATH_NOT_EXPORTED' ? nearestManifest() : null;
  console.log(JSON.stringify([manifest, installed, declared, byPath, lookup(declared), nearest]));
}
"""
        output = subprocess.check_output(["node", "-e", script], cwd=directory,
                                         input=json.dumps(manifests), encoding="utf-8")
    rows = [json.loads(line) for line in output.split("\n") if line]
    if [path for path, *_ in rows] != manifests:
        raise ValueError("Expected one probe result for each manifest")
    blocked = [row for row in rows if row[3] == "ERR_PACKAGE_PATH_NOT_EXPORTED"]
    if evidence:
        with tarfile.open(tarball) as archive:
            for expected, _, _, _, _, actual in blocked:
                expected_version = json.load(archive.extractfile(expected)).get("version")
                record = {"expected": expected, "expectedVersion": expected_version, "nearest": actual}
                if actual.startswith("package/"):
                    record["nearestVersion"] = json.load(archive.extractfile(actual)).get("version")
                print(json.dumps(record))
        return
    for label, column in [("installed", 3), ("declared", 4)]:
        print(label, json.dumps(dict(Counter(row[column] for row in rows)), sort_keys=True))
    outcomes = Counter()
    for expected, _, _, _, _, actual in blocked:
        if actual == expected:
            outcomes["exact"] += 1
        elif actual.endswith("/package.json"):
            outcomes["other target"] += 1
            print("nearest mismatch", expected, actual)
        else:
            outcomes[actual] += 1
    print("nearest manifest after blocked lookup", json.dumps(dict(outcomes), sort_keys=True))
    for path, installed, declared, by_path, by_name, nearest in rows:
        if installed != declared:
            print(path, declared, by_path, by_name)



if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tarball", type=Path)
    parser.add_argument("--evidence", action="store_true", help="emit one JSON record per blocked installed-name lookup")
    args = parser.parse_args()
    probe(args.tarball, args.evidence)
