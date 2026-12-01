"""Survey repeated GitHub issue keys within individual archived CPython release notes."""
import argparse
from collections import defaultdict
import io
import json
import re
import subprocess
from zipfile import ZipFile


def survey(repo, revision):
    git = ["git", "-C", repo]
    commit = subprocess.check_output(git + ["rev-parse", "--verify", "--end-of-options", revision + "^{commit}"],
                                     text=True).strip()
    data = subprocess.check_output(git + ["archive", "--format=zip", commit, "Misc/NEWS.d"])
    groups = defaultdict(list)
    bodies = defaultdict(set)
    releases = 0
    with ZipFile(io.BytesIO(data)) as archive:
        for name in sorted(archive.namelist()):
            if not re.fullmatch(r"Misc/NEWS\.d/\d[^/]*\.rst", name):
                continue
            releases += 1
            lines = archive.read(name).decode("utf-8").splitlines()
            for line, value in enumerate(lines, 1):
                match = re.fullmatch(r"\.\. gh-issue: (\d+)", value)
                if match:
                    key = (name, match[1])
                    groups[key].append(line)
                    start = line
                    while start < len(lines) and lines[start].startswith(".. "):
                        start += 1
                    if start == len(lines) or lines[start] != "":
                        raise ValueError(f"Unexpected header at {name}:{line}")
                    end = start + 1
                    while end < len(lines):
                        if (lines[end] == ".." and end + 2 < len(lines)
                                and lines[end + 1] == "" and re.match(r"\.\. (?:date|bpo|gh-issue|cve): ", lines[end + 2])):
                            break
                        end += 1
                    body = "\n".join(lines[start + 1:end]).strip("\n")
                    if not body:
                        raise ValueError(f"Empty entry at {name}:{line}")
                    bodies[key].add(body)
    repeated = {key: lines for key, lines in groups.items() if len(lines) > 1}
    return dict(commit=commit, releaseFiles=releases, issueRows=sum(map(len, groups.values())),
                distinctReleaseIssuePairs=len(groups), repeatedPairs=len(repeated),
                duplicateBodyOccurrences=sum(len(lines) - len(bodies[key]) for key, lines in repeated.items()),
                repeated=[dict(file=name, issue=issue, lines=lines, distinctBodies=len(bodies[name, issue])) for (name, issue), lines in repeated.items()])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("revision")
    args = parser.parse_args()
    print(json.dumps(survey(args.repo, args.revision), indent=2))
