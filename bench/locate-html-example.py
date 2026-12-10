"""Read one displayed interactive example from a UTF-8 HTML member in a ZIP."""
import argparse
import hashlib
from html.parser import HTMLParser
from io import TextIOWrapper
import json
import re
from zipfile import BadZipFile, ZipFile


class PageTitle(HTMLParser):
    def __init__(self, anchor=None):
        super().__init__()
        self.anchor = anchor
        self.anchor_matches = 0
        self.parts = []
        self.in_title = False
        self.done = False

    def handle_starttag(self, tag, attrs):
        if self.anchor is not None and dict(attrs).get("id") == self.anchor:
            self.anchor_matches += 1
        if tag == "body":
            self.done = True
        if tag == "title" and not self.done:
            self.in_title = True

    def handle_endtag(self, tag):
        if tag in ("title", "head"):
            self.in_title = False
            self.done = True

    def handle_data(self, data):
        if self.in_title:
            self.parts.append(data)


def find_title(raw, title, anchor=None):
    wanted = " ".join(title.split())
    if not wanted:
        raise ValueError("Expected a nonempty page title")
    if anchor == "":
        raise ValueError("Expected a nonempty element ID")
    matches = {}
    candidates = []
    seen = set()
    with ZipFile(raw) as archive:
        for info in archive.infolist():
            if not info.filename.lower().endswith(".html"):
                continue
            if info.filename in seen:
                raise ValueError(f"Repeated HTML member: {info.filename}")
            seen.add(info.filename)
            parser = PageTitle(anchor)
            with archive.open(info) as source, TextIOWrapper(source, encoding="utf-8-sig") as text:
                while not parser.done and (chunk := text.read(8192)):
                    parser.feed(chunk)
                if not parser.done:
                    parser.close()
                if " ".join("".join(parser.parts).split()) != wanted:
                    continue
                if anchor is not None:
                    while chunk := text.read(8192):
                        parser.feed(chunk)
                parser.close()
            if anchor is None or parser.anchor_matches:
                candidates.append(info.filename)
                if anchor is not None:
                    matches[info.filename] = parser.anchor_matches
    result = {"title": wanted, "candidates": sorted(candidates)}
    if anchor is not None:
        result.update(anchor=anchor, elementMatches=sum(matches.values()),
                      matchesByMember={name: matches[name] for name in sorted(matches)})
    return result


class Sessions(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = None
        self.blocks = []

    def handle_starttag(self, tag, attrs):
        if tag == "pre":
            self.parts = []

    def handle_data(self, data):
        if self.parts is not None:
            self.parts.append(data)

    def handle_endtag(self, tag):
        if tag != "pre" or self.parts is None:
            return
        lines = "".join(self.parts).splitlines()
        self.parts = None
        if not lines or not lines[0].startswith(">>> "):
            return
        examples = []
        for line in lines:
            if line.startswith(">>> "):
                examples.append(([line], []))
            elif (line == "..." or line.startswith("... ")) and not examples[-1][1]:
                examples[-1][0].append(line)
            else:
                examples[-1][1].append(line)
        self.blocks.append(examples)


def read_blocks(raw, member):
    with ZipFile(raw) as archive:
        matches = [info for info in archive.infolist() if info.filename == member and not info.is_dir()]
        if len(matches) != 1:
            raise ValueError(f"Expected one file named {member}, found {len(matches)}")
        parser = Sessions()
        parser.feed(archive.read(matches[0]).decode("utf-8"))
        parser.close()
    return parser.blocks


def find_saved(raw, member, saved):
    if not isinstance(saved, dict):
        raise ValueError("Expected a saved example object")
    for key in ("commandLines", "responseLines"):
        lines = saved.get(key)
        if not isinstance(lines, list) or not all(isinstance(line, str) for line in lines):
            raise ValueError(f"Expected {key} to be an array of strings")
    if not saved["commandLines"]:
        raise ValueError("Expected at least one command line")
    wanted = (saved["commandLines"], saved["responseLines"])
    candidates = [{"block": b, "prompt": p}
                  for b, block in enumerate(read_blocks(raw, member), 1)
                  for p, example in enumerate(block, 1) if example == wanted]
    return {"member": member, "candidates": candidates}


def lookup(raw, member, block, position):
    blocks = read_blocks(raw, member)
    if not 1 <= block <= len(blocks):
        raise ValueError(f"Block {block} outside page with {len(blocks)} interactive blocks")
    examples = blocks[block - 1]
    if not 1 <= position <= len(examples):
        raise ValueError(f"Prompt {position} outside block with {len(examples)} prompts")
    command, response = examples[position - 1]
    return {"member": member, "block": block, "prompt": position,
            "commandLines": command, "responseLines": response}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archive")
    cli.add_argument("member", nargs="?", help="exact archive member path")
    cli.add_argument("block", type=int, nargs="?", help="one-based interactive block number")
    cli.add_argument("prompt", type=int, nargs="?", help="one-based prompt number within the block")
    cli.add_argument("--expect-archive-sha256", metavar="HEX")
    cli.add_argument("--find-saved", metavar="JSON", help="locate matching saved command and response lines")
    cli.add_argument("--find-title", metavar="TITLE", help="list HTML member paths matching the full page title")
    cli.add_argument("--anchor", metavar="ID", help="restrict title matches to this exact HTML element ID")
    args = cli.parse_args()
    if args.anchor is not None and args.find_title is None:
        cli.error("--anchor requires --find-title")
    if args.find_title is not None:
        if args.member is not None or args.find_saved is not None:
            cli.error("--find-title takes only the archive and page title")
    elif args.member is None:
        cli.error("provide an exact member path")
    elif args.find_saved is None and (args.block is None or args.prompt is None):
        cli.error("provide block and prompt, or --find-saved JSON")
    if args.find_saved is not None and (args.block is not None or args.prompt is not None):
        cli.error("--find-saved cannot be combined with block or prompt")
    try:
        with open(args.archive, "rb") as raw:
            if args.expect_archive_sha256 is not None:
                if not re.fullmatch(r"[0-9a-fA-F]{64}", args.expect_archive_sha256):
                    raise ValueError("Expected a 64-digit SHA-256 hex digest")
                digest = hashlib.sha256()
                for chunk in iter(lambda: raw.read(1024 * 1024), b""):
                    digest.update(chunk)
                if digest.hexdigest() != args.expect_archive_sha256.lower():
                    raise ValueError("Archive SHA-256 differs from the expected digest")
                raw.seek(0)
            if args.find_title is not None:
                result = find_title(raw, args.find_title, args.anchor)
            elif args.find_saved is None:
                result = lookup(raw, args.member, args.block, args.prompt)
            else:
                with open(args.find_saved, encoding="utf-8-sig") as saved:
                    result = find_saved(raw, args.member, json.load(saved))
    except (BadZipFile, OSError, ValueError) as error:
        cli.exit(1, f"{error}\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
