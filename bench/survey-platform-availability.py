"""Count source-level availability declarations with indented follow-on text."""
import argparse
import io
import json
import re
import subprocess
from zipfile import ZipFile


def survey(repo, revision):
    git = ["git", "-C", repo]
    commit = subprocess.check_output(
        git + ["rev-parse", "--verify", "--end-of-options", revision + "^{commit}"],
        text=True,
    ).strip()
    data = subprocess.check_output(git + ["archive", "--format=zip", commit, "Doc/library"])
    files = directives = 0
    expanded = []
    with ZipFile(io.BytesIO(data)) as archive:
        for name in sorted(archive.namelist()):
            if not name.endswith(".rst"):
                continue
            files += 1
            lines = archive.read(name).decode("utf-8").expandtabs(8).splitlines()
            for index, line in enumerate(lines):
                match = re.fullmatch(r"( *)\.\. availability::\s+\S.*", line)
                if not match:
                    continue
                directives += 1
                after = index + 1
                while after < len(lines) and not lines[after].strip():
                    after += 1
                if after < len(lines) and len(lines[after]) - len(lines[after].lstrip()) > len(match[1]):
                    expanded.append({"file": name, "line": index + 1, "nextTextLine": after + 1})
    return {"commit": commit, "rstFiles": files, "directives": directives,
            "withIndentedText": len(expanded), "examples": expanded}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("revision")
    args = parser.parse_args()
    print(json.dumps(survey(args.repo, args.revision), indent=2))
