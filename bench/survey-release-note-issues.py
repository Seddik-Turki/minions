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
    releases = 0
    with ZipFile(io.BytesIO(data)) as archive:
        for name in sorted(archive.namelist()):
            if not re.fullmatch(r"Misc/NEWS\.d/\d[^/]*\.rst", name):
                continue
            releases += 1
            for line, value in enumerate(archive.read(name).decode("utf-8").splitlines(), 1):
                match = re.fullmatch(r"\.\. gh-issue: (\d+)", value)
                if match:
                    groups[name, match[1]].append(line)
    repeated = {key: lines for key, lines in groups.items() if len(lines) > 1}
    return dict(commit=commit, releaseFiles=releases, issueRows=sum(map(len, groups.values())),
                distinctReleaseIssuePairs=len(groups), repeatedPairs=len(repeated),
                repeated=[dict(file=name, issue=issue, lines=lines) for (name, issue), lines in repeated.items()])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("revision")
    args = parser.parse_args()
    print(json.dumps(survey(args.repo, args.revision), indent=2))
