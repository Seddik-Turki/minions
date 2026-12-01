"""Find string-format examples with matching inputs and different evaluation modes."""
from collections import Counter, defaultdict
import io
import json
from pathlib import Path, PurePosixPath
import subprocess
import sys
from zipfile import ZipFile

REVISION = "e2a68a15cd490750fd6b95e604e4054d7d978d1f"


def survey(repo):
    folder = "validation/tests"
    data = subprocess.check_output(["git", "-C", repo, "archive", "--format=zip", REVISION, folder])
    modes = ("format-annotation", "format-assertion")
    records = defaultdict(lambda: defaultdict(set))
    counts = Counter()
    with ZipFile(io.BytesIO(data)) as archive:
        for filename in sorted(archive.namelist()):
            path = PurePosixPath(filename)
            if str(path.parent) != folder or not path.match("format-*.json"):
                continue
            for group in json.loads(archive.read(filename))["tests"]:
                tags = group.get("tags", [])
                if len(tags) != 1 or tags[0] not in modes or set(group["schema"]) != {"format"}:
                    continue
                for case in group["tests"]:
                    if not isinstance(case["data"], str) or not isinstance(case["valid"], bool):
                        continue
                    if "tags" in case or "compatibility" in case:
                        continue
                    counts[tags[0]] += 1
                    key = (filename, group.get("compatibility"), group["schema"]["format"], case["data"])
                    records[key][tags[0]].add(case["valid"])
    pairs = []
    for (file, compatibility, fmt, instance), expected in records.items():
        if all(mode in expected for mode in modes):
            pairs.append(dict(file=file, compatibility=compatibility, format=fmt, instance=instance,
                              annotation=sorted(expected[modes[0]]), assertion=sorted(expected[modes[1]])))
    return dict(revision=REVISION, rows=counts, matched=len(pairs),
                opposite=sum(row["annotation"] == [True] and row["assertion"] == [False] for row in pairs),
                pairs=pairs)


if __name__ == "__main__":
    print(json.dumps(survey(Path(sys.argv[1])), indent=2))
