"""Recheck saved [page, element ID] pairs against UTF-8 HTML in a ZIP."""
import argparse
from collections import Counter, defaultdict
from html.parser import HTMLParser
import json
from pathlib import Path
from zipfile import BadZipFile, ZipFile


class ElementIds(HTMLParser):
    def __init__(self):
        super().__init__()
        self.counts = Counter()

    def handle_starttag(self, tag, attrs):
        value = dict(attrs).get("id")
        if value:
            self.counts[value] += 1


def check(archive, citations, prefix):
    if not isinstance(citations, list):
        raise ValueError("expected a JSON array of [page, element ID] pairs")
    requested = defaultdict(set)
    for index, pair in enumerate(citations, 1):
        if not (isinstance(pair, list) and len(pair) == 2
                and all(isinstance(v, str) and v for v in pair)):
            raise ValueError(f"citation {index}: expected two nonempty strings")
        requested[pair[0]].add(pair[1])

    prefix = prefix.rstrip("/") + "/" if prefix else ""
    members = {prefix + page: page for page in requested}
    results = {}
    for member in archive.infolist():
        page = members.get(member.filename)
        if page is None or member.is_dir():
            continue
        if page in results:
            raise ValueError(f"duplicate ZIP member: {member.filename}")
        parser = ElementIds()
        parser.feed(archive.read(member).decode("utf-8-sig"))
        parser.close()
        results[page] = {key: parser.counts[key] for key in requested[page]}
    return [{"page": page, "id": key, "matches": results.get(page, {}).get(key)}
            for page, key in citations]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("citations", type=Path)
    parser.add_argument("--prefix", default="", help="directory inside the ZIP containing the manual")
    args = parser.parse_args()
    try:
        citations = json.loads(args.citations.read_text(encoding="utf-8-sig"))
        with ZipFile(args.archive) as archive:
            rows = check(archive, citations, args.prefix)
    except (OSError, BadZipFile, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(rows, separators=(",", ":")))


if __name__ == "__main__":
    main()
