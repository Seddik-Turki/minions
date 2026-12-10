"""Locate source-order heading level jumps in generated UTF-8 HTML."""
import argparse
from collections import Counter
from urllib.parse import unquote
from html.parser import HTMLParser
import json
from pathlib import Path


VOID = set("area base br col embed hr img input link meta param source track wbr".split())
LEVELS = {f"h{level}": level for level in range(1, 7)}


class Outline(HTMLParser):
    def __init__(self, scope):
        super().__init__()
        self.scope = scope
        self.stack = []
        self.last = {}
        self.landmarks = 0
        self.headings = 0
        self.jumps = []

    def handle_starttag(self, tag, attrs):
        region = self.stack[-1][1] if self.stack else None
        role = dict(attrs).get("role")
        if role == "main" or (tag == "main" and not role):
            self.landmarks += 1
            region = self.landmarks
        elif role == "navigation" or (tag == "nav" and not role):
            region = None
        if tag not in VOID:
            self.stack.append((tag, region))
        if tag not in LEVELS or (self.scope == "main" and region is None):
            return
        key = 0 if self.scope == "page" else region
        line, column = self.getpos()
        row = {"line": line, "column": column + 1, "level": LEVELS[tag]}
        previous = self.last.get(key)
        if previous and row["level"] > previous["level"] + 1:
            self.jumps.append({"from": previous, "to": row})
        self.last[key] = row
        self.headings += 1

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index][0] == tag:
                del self.stack[index:]
                break

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID:
            self.handle_endtag(tag)


class HeadingInventory(Outline):
    """Collect normalized descendant text while preserving source order."""
    def __init__(self, scope):
        super().__init__(scope)
        self.entries = []
        self.regions = []
        self.open_headings = []

    def handle_starttag(self, tag, attrs):
        count = self.headings
        super().handle_starttag(tag, attrs)
        if self.headings != count:
            line, column = self.getpos()
            entry = {"line": line, "column": column + 1, "level": LEVELS[tag]}
            self.entries.append(entry)
            self.regions.append(0 if self.scope == "page" else self.stack[-1][1])
            self.open_headings.append((len(self.stack), entry, []))

    def find(self, text, parent=None):
        label = " ".join(text.split())
        parent_label = None if parent is None else " ".join(parent.split())
        outlines = {}
        matches = []
        for entry, region in zip(self.entries, self.regions):
            ancestors = outlines.setdefault(region, [])
            while ancestors and ancestors[-1]["level"] >= entry["level"]:
                ancestors.pop()
            nearest = ancestors[-1]["text"] if ancestors else None
            if entry["text"] == label and (parent_label is None or nearest == parent_label):
                matches.append({**entry, "parent": nearest})
            ancestors.append(entry)
        return matches

    def handle_data(self, data):
        for _, _, parts in self.open_headings:
            parts.append(data)

    def finish_headings(self, depth):
        while self.open_headings and self.open_headings[-1][0] > depth:
            _, entry, parts = self.open_headings.pop()
            entry["text"] = " ".join("".join(parts).split())

    def handle_endtag(self, tag):
        super().handle_endtag(tag)
        self.finish_headings(len(self.stack))

    def close(self):
        super().close()
        self.finish_headings(0)


class LinkedHeadings(HeadingInventory):
    """Keep advertised fragment links to unique IDs on the heading or its ancestors."""
    def __init__(self, scope):
        super().__init__(scope)
        self.ids = Counter()
        self.ancestor_ids = []
        self.links = []

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        element_id = attributes.get("id")
        if element_id:
            self.ids[element_id] += 1
        if tag not in VOID:
            self.ancestor_ids.append(element_id)
        super().handle_starttag(tag, attrs)
        if tag != "a" or not self.open_headings:
            return
        href = attributes.get("href") or ""
        classes = (attributes.get("class") or "").split()
        if "headerlink" in classes and href.startswith("#") and len(href) > 1:
            depth, entry, _ = self.open_headings[-1]
            try:
                fragment = unquote(href[1:], errors="strict")
            except UnicodeDecodeError:
                return
            if fragment in self.ancestor_ids[:depth]:
                self.links.append((entry, href, fragment))

    def handle_endtag(self, tag):
        super().handle_endtag(tag)
        del self.ancestor_ids[len(self.stack):]

    def close(self):
        super().close()
        for entry in self.entries:
            entry["fragmentLinks"] = []
        for entry, href, fragment in self.links:
            if self.ids[fragment] == 1 and href not in entry["fragmentLinks"]:
                entry["fragmentLinks"].append(href)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("page", type=Path)
    parser.add_argument("--scope", choices=("page", "main"), default="page")
    parser.add_argument("--require-main", action="store_true",
                        help="fail if main scope finds no main landmark")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--inventory", action="store_true",
                        help="include ordered headings with normalized descendant text and one-based positions")
    mode.add_argument("--find-heading", metavar="TEXT",
                      help="return all headings matching the case-sensitive normalized text")
    parser.add_argument("--parent-heading", metavar="TEXT",
                        help="limit matches to the nearest preceding lower-level heading in the outline")
    parser.add_argument("--fragment-links", action="store_true",
                        help="include Sphinx headerlinks to unique heading or ancestor IDs")
    args = parser.parse_args()
    if args.fragment_links and not args.inventory and args.find_heading is None:
        parser.error("--fragment-links requires --inventory or --find-heading")
    if args.parent_heading is not None and args.find_heading is None:
        parser.error("--parent-heading requires --find-heading")
    if args.require_main and args.scope != "main":
        parser.error("--require-main requires --scope main")
    if args.fragment_links:
        report = LinkedHeadings(args.scope)
    elif args.inventory or args.find_heading is not None:
        report = HeadingInventory(args.scope)
    else:
        report = Outline(args.scope)
    with args.page.open(encoding="utf-8") as source:
        for line in source:
            report.feed(line)
    report.close()
    if args.require_main and report.landmarks == 0:
        parser.exit(1, f"{args.page}: no main landmark found\n")
    if args.find_heading is not None:
        print(json.dumps({"matches": report.find(args.find_heading, args.parent_heading)}))
        return
    output = {"scope": args.scope, "mainLandmarks": report.landmarks,
              "headings": report.headings, "jumps": report.jumps}
    if args.inventory:
        output["inventory"] = report.entries
    print(json.dumps(output))


if __name__ == "__main__":
    main()
