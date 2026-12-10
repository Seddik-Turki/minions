"""Read one displayed interactive example from a UTF-8 HTML member in a ZIP."""
import argparse
import hashlib
from html.parser import HTMLParser
import json
import re
from zipfile import BadZipFile, ZipFile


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


def lookup(raw, member, block, position):
    with ZipFile(raw) as archive:
        matches = [info for info in archive.infolist() if info.filename == member and not info.is_dir()]
        if len(matches) != 1:
            raise ValueError(f"Expected one file named {member}, found {len(matches)}")
        parser = Sessions()
        parser.feed(archive.read(matches[0]).decode("utf-8"))
        parser.close()
    if not 1 <= block <= len(parser.blocks):
        raise ValueError(f"Block {block} outside page with {len(parser.blocks)} interactive blocks")
    examples = parser.blocks[block - 1]
    if not 1 <= position <= len(examples):
        raise ValueError(f"Prompt {position} outside block with {len(examples)} prompts")
    command, response = examples[position - 1]
    return {"member": member, "block": block, "prompt": position,
            "commandLines": command, "responseLines": response}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archive")
    cli.add_argument("member", help="exact archive member path")
    cli.add_argument("block", type=int, help="one-based interactive block number")
    cli.add_argument("prompt", type=int, help="one-based prompt number within the block")
    cli.add_argument("--expect-archive-sha256", metavar="HEX")
    args = cli.parse_args()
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
            result = lookup(raw, args.member, args.block, args.prompt)
    except (BadZipFile, OSError, ValueError) as error:
        cli.exit(1, f"{error}\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
