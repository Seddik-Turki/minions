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


ALIAS = re.compile(r"npm[ \t]+run[ \t]+([a-zA-Z0-9_][a-zA-Z0-9:_./-]*)")


def follow(scripts, name):
    chain = [name]
    seen = {name}
    while True:
        command = scripts[name].strip(" \t\r\n")
        alias = ALIAS.fullmatch(command)
        if not alias:
            return chain, command, None
        name = alias[1]
        chain.append(name)
        if name in seen:
            return chain, None, "cycle"
        if name not in scripts:
            return chain, None, "undeclared"
        seen.add(name)


def check_archive(filename, expected_sha256=None, *, follow_aliases=False):
    members = set()
    manifests = load_manifests(filename, expected_sha256, regular_members=members)
    counts = {"scripts": 0, "checked": 0, "present": 0, "outsideGrammar": 0}
    missing = []
    unresolved = []
    for path, manifest in sorted(manifests.items()):
        scripts = manifest.get("scripts", {})
        if not isinstance(scripts, dict):
            raise ValueError(f"Expected a scripts object at {path}")
        for name, command in scripts.items():
            if not isinstance(command, str):
                raise ValueError(f"Expected a string for script {name!r} at {path}")
        for name, command in sorted(scripts.items()):
            counts["scripts"] += 1
            chain = [name]
            if follow_aliases:
                chain, command, issue = follow(scripts, name)
                if issue:
                    unresolved.append({"manifest": path, "chain": chain, "reason": issue})
                    continue
            match = DIRECT_NODE.fullmatch(command.strip(" \t\r\n"))
            if not match:
                counts["outsideGrammar"] += 1
                continue
            counts["checked"] += 1
            target = str(PurePosixPath(path).parent / match[1])
            if target in members:
                counts["present"] += 1
            else:
                row = {"manifest": path, "script": name, "target": target}
                if len(chain) > 1:
                    row["chain"] = chain
                missing.append(row)
    result = {"counts": counts, "missingRegularFiles": missing}
    if follow_aliases:
        result["unresolvedAliases"] = unresolved
        counts["unresolved"] = len(unresolved)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("--expect-archive-sha256", metavar="HEX")
    parser.add_argument("--follow-aliases", action="store_true",
                        help="follow bare npm run NAME commands within each requesting manifest")
    args = parser.parse_args()
    try:
        result = check_archive(args.archive, args.expect_archive_sha256, follow_aliases=args.follow_aliases)
    except (OSError, EOFError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
