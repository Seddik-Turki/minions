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


class SectionLeads(ElementIds):
    def __init__(self):
        super().__init__()
        self.sections = []
        self.started = set()
        self.text = None
        self.by_quote = defaultdict(list)

    def finish_paragraph(self):
        if self.text is not None:
            quote = " ".join("".join(self.text).split())
            if quote:
                self.by_quote[quote].append(tuple(self.sections))
            self.text = None

    def handle_starttag(self, tag, attrs):
        super().handle_starttag(tag, attrs)
        if tag in ("section", "p"):
            self.finish_paragraph()
        if tag == "section":
            self.sections.append(dict(attrs).get("id"))
        elif tag == "p" and self.sections:
            section = self.sections[-1]
            if section and section not in self.started:
                self.started.add(section)
                self.text = []

    def handle_data(self, data):
        if self.text is not None:
            self.text.append(data)

    def handle_endtag(self, tag):
        if tag in ("section", "p"):
            self.finish_paragraph()
        if tag == "section" and self.sections:
            self.sections.pop()


def check(archive, citations, prefix, locate_leads=False):
    if not isinstance(citations, list):
        raise ValueError("expected a JSON array of citations")
    requested = defaultdict(list)
    rows = []
    for index, pair in enumerate(citations, 1):
        if not (isinstance(pair, list) and len(pair) in ((3, 4) if locate_leads else (2,))
                and all(isinstance(v, str) and v for v in pair)):
            shape = "[page, ID, quote, optional enclosing ID]" if locate_leads else "[page, ID]"
            raise ValueError(f"citation {index}: expected {shape} with nonempty strings")
        if locate_leads and not pair[2].strip():
            raise ValueError(f"citation {index}: empty normalized quote")
        page, key = pair[:2]
        row = {"page": page, "id": key, "matches": None}
        if locate_leads:
            row["candidateIds"] = []
        requested[page].append(len(rows))
        rows.append(row)

    prefix = prefix.rstrip("/") + "/" if prefix else ""
    members = {prefix + page: page for page in requested}
    seen = set()
    for member in archive.infolist():
        page = members.get(member.filename)
        if page is None or member.is_dir():
            continue
        if page in seen:
            raise ValueError(f"duplicate ZIP member: {member.filename}")
        parser = SectionLeads() if locate_leads else ElementIds()
        parser.feed(archive.read(member).decode("utf-8-sig"))
        parser.close()
        seen.add(page)
        for index in requested[page]:
            row = rows[index]
            row["matches"] = parser.counts[row["id"]]
            if locate_leads:
                pair = citations[index]
                quote = " ".join(pair[2].split())
                row["candidateIds"] = [path[-1] for path in parser.by_quote.get(quote, ())
                                       if parser.counts[path[-1]] == 1
                                       and (len(pair) == 3 or pair[3] in path[:-1])]
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("citations", type=Path)
    parser.add_argument("--prefix", default="", help="directory inside the ZIP containing the manual")
    parser.add_argument("--locate-leads", action="store_true",
                        help="read [page, ID, quote, optional enclosing section ID] rows")
    parser.add_argument("--require-original-leads", action="store_true",
                        help="locate leads and exit 3 if any saved ID no longer identifies its quote")
    args = parser.parse_args()
    try:
        citations = json.loads(args.citations.read_text(encoding="utf-8-sig"))
        with ZipFile(args.archive) as archive:
            rows = check(archive, citations, args.prefix, args.locate_leads or args.require_original_leads)
    except (OSError, BadZipFile, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(rows, separators=(",", ":")))
    if args.require_original_leads and any(row["id"] not in row["candidateIds"] for row in rows):
        raise SystemExit(3)


if __name__ == "__main__":
    main()
