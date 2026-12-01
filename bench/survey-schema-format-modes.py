"""Find string-format examples with matching inputs and different evaluation modes."""
import argparse
from collections import Counter, defaultdict
import io
import json
from pathlib import Path, PurePosixPath
import subprocess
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


def replay(report, record_environment=False):
    import platform
    from importlib.metadata import distributions, version
    from jsonschema import Draft202012Validator

    checker = Draft202012Validator.FORMAT_CHECKER
    for row in report["pairs"]:
        schema = {"format": row["format"]}
        row["registered"] = row["format"] in checker.checkers
        row["defaultValid"] = Draft202012Validator(schema).is_valid(row["instance"])
        row["checkedValid"] = Draft202012Validator(schema, format_checker=checker).is_valid(row["instance"])
    report["runtime"] = {"validator": "Draft202012Validator", "jsonschema": version("jsonschema"),
                         "registeredFormats": sorted(checker.checkers)}
    if record_environment:
        report["runtime"]["python"] = platform.python_version()
        report["runtime"]["installedDistributions"] = sorted(
            ({"name": dist.metadata["Name"], "version": dist.version} for dist in distributions()),
            key=lambda entry: (entry["name"].lower(), entry["version"]),
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("--validate", action="store_true", help="run both modes using installed python-jsonschema")
    parser.add_argument("--record-environment", action="store_true",
                        help="include installed distribution names and versions from an isolated validation environment")
    args = parser.parse_args()
    if args.record_environment and not args.validate:
        parser.error("--record-environment requires --validate")
    report = survey(args.repo)
    if args.validate:
        replay(report, args.record_environment)
    print(json.dumps(report, indent=2))
