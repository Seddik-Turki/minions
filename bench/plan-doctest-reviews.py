"""Queue new parseable doctest block texts, assuming all previous block texts were reviewed."""
import argparse
import doctest
import hashlib
import json
from pathlib import Path
import runpy
from zipfile import BadZipFile, ZipFile


BlockReader = runpy.run_path(str(Path(__file__).with_name("audit-html-headings.py")))["BlockReader"]


class InteractiveBlocks(BlockReader):
    def __init__(self):
        super().__init__("page", None)
        self.examples = []
        self.unparseable = []
        self.parser = doctest.DocTestParser()

    def finish_block(self, text):
        if ">>>" not in text:
            return
        try:
            examples = self.parser.get_examples(text)
        except ValueError:
            self.unparseable.append(self.count)
            return
        if examples:
            self.examples.append((self.count, text))


def scan(path):
    groups = {}
    skipped = []
    with ZipFile(path) as archive:
        names = sorted(name for name in archive.namelist() if name.lower().endswith(".html"))
        if len(names) != len(set(names)):
            raise ValueError(f"Repeated HTML member in {path}")
        for name in names:
            page = InteractiveBlocks()
            page.feed(archive.read(name).decode("utf-8-sig"))
            page.close()
            skipped.extend([name, number] for number in page.unparseable)
            for number, text in page.examples:
                groups.setdefault(text, []).append([name, number])
    return groups, skipped


def review_queue(previous, current):
    old, old_skipped = scan(previous)
    new, new_skipped = scan(current)
    jobs = []
    for text, locations in new.items():
        if text in old:
            continue
        body = text.encode("utf-8")
        jobs.append({"sha256": hashlib.sha256(body).hexdigest(), "bytes": len(body),
                     "locations": locations})
    return {"jobs": jobs, "unparseable": {"previous": old_skipped, "current": new_skipped}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path)
    parser.add_argument("current", type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(review_queue(args.previous, args.current), separators=(",", ":")))
    except (BadZipFile, OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
