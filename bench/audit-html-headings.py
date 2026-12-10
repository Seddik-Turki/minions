"""Locate source-order heading level jumps in generated UTF-8 HTML."""
import argparse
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("page", type=Path)
    parser.add_argument("--scope", choices=("page", "main"), default="page")
    parser.add_argument("--require-main", action="store_true",
                        help="fail if main scope finds no main landmark")
    args = parser.parse_args()
    if args.require_main and args.scope != "main":
        parser.error("--require-main requires --scope main")
    report = Outline(args.scope)
    with args.page.open(encoding="utf-8") as source:
        for line in source:
            report.feed(line)
    report.close()
    if args.require_main and report.landmarks == 0:
        parser.exit(1, f"{args.page}: no main landmark found\n")
    print(json.dumps({"scope": args.scope, "mainLandmarks": report.landmarks,
                      "headings": report.headings, "jumps": report.jumps}))


if __name__ == "__main__":
    main()
