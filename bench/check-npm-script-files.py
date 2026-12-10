"""Check archive presence for simple Node script inputs without running package scripts."""
import argparse
import json
import re
import runpy
import tarfile
from pathlib import Path, PurePosixPath

load_manifests = runpy.run_path(str(Path(__file__).with_name("locate-npm-dependency.py")))["load_manifests"]
# A deliberately narrow shell grammar keeps flags, expansion and chaining out of the result.
DIRECT_NODE = re.compile(r"node[ \t]+((?:\./)?(?:[\w@][\w.@-]*/)*[\w@][\w.@-]*\.(?:js|cjs|mjs))", re.ASCII)


def check_archive(filename, expected_sha256=None):
    members = set()
    manifests = load_manifests(filename, expected_sha256, regular_members=members)
    counts = {"scripts": 0, "checked": 0, "present": 0, "outsideGrammar": 0}
    missing = []
    for path, manifest in sorted(manifests.items()):
        scripts = manifest.get("scripts", {})
        if not isinstance(scripts, dict):
            raise ValueError(f"Expected a scripts object at {path}")
        for name, command in sorted(scripts.items()):
            if not isinstance(command, str):
                raise ValueError(f"Expected a string for script {name!r} at {path}")
            counts["scripts"] += 1
            match = DIRECT_NODE.fullmatch(command.strip(" \t\r\n"))
            if not match:
                counts["outsideGrammar"] += 1
                continue
            counts["checked"] += 1
            target = str(PurePosixPath(path).parent / match[1])
            if target in members:
                counts["present"] += 1
            else:
                missing.append({"manifest": path, "script": name, "target": target})
    return {"counts": counts, "missingRegularFiles": missing}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("--expect-archive-sha256", metavar="HEX")
    args = parser.parse_args()
    try:
        result = check_archive(args.archive, args.expect_archive_sha256)
    except (OSError, EOFError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
