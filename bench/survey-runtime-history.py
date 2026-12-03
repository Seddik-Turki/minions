"""Compare version labels and fixed runtime file inventories across Minions history."""
import json
import subprocess
from collections import Counter
from functools import lru_cache

TIP = "4c0ef9ef1f360169d47b2a6d0ef0d4ca2192a446"


def git(*args):
    return subprocess.check_output(["git", *args])


@lru_cache(maxsize=None)
def manifest(oid):
    return json.loads(git("cat-file", "blob", oid))


def survey():
    package = json.loads(git("show", TIP + ":package.json"))
    base = {f for f in package["files"] if "/" not in f and f.endswith(".mjs")}
    base.update(["bin/free-sidekick.mjs", "routes.json", "providers.json"])
    expanded = base | {f for f in package["files"] if f.startswith("bin/") and f.endswith(".mjs")}
    history = git("log", "--first-parent", "--diff-merges=first-parent", "--reverse",
                  "--format=%x00commit:%H", "--raw", "--no-abbrev", "--no-renames", "-z", TIP)
    counts = Counter()
    guides = {"skills/free-sidekick/" + name for name in ("SKILL.md", "REFERENCE.md", "MODELS.md")}
    instruction_changes = Counter()
    guide_only_paths = Counter()
    extra = []
    version = None
    for record in history.split(b"\0commit:")[1:]:
        revision, *fields = record.rstrip(b"\0").split(b"\0")
        assert len(fields) % 2 == 0
        paths = set()
        previous = version
        for header, path in zip(fields[::2], fields[1::2]):
            _, _, old, new, _ = header.split()
            if old == new:
                continue
            name = path.decode("utf8", errors="surrogateescape")
            paths.add(name)
            if name == "package.json":
                version = None if not new.strip(b"0") else manifest(new.decode()).get("version")
        counts["commits"] += 1
        if previous is None or version is None:
            continue
        counts["versionedPairs"] += 1
        if version != previous:
            counts["versionChanged"] += 1
            continue
        counts["sameVersion"] += 1
        if paths & guides:
            instruction_changes["withRuntimeChange" if paths & expanded else "withoutRuntimeChange"] += 1
            if not paths & expanded:
                guide_only_paths.update(paths & guides)
        if paths & expanded:
            counts["sameVersionRuntimeChanged"] += 1
            if paths & base:
                counts["visibleWithOlderInventory"] += 1
            else:
                extra.append({"revision": revision.decode(), "paths": sorted(paths & expanded)})
    return {"tip": TIP, "counts": counts, "additionalChanges": extra,
            "sameVersionGuideChanges": instruction_changes, "guidePathsWithoutRuntimeChange": guide_only_paths}


if __name__ == "__main__":
    print(json.dumps(survey(), indent=2))
