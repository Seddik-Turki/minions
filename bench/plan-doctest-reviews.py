"""Queue new parseable doctest block texts, with optional filtering by previously accepted digests."""
import argparse
import doctest
import hashlib
import json
from pathlib import Path
import re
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


def read_accepted(path):
    entries = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(entries, list) or not all(
            isinstance(key, str) and re.fullmatch(r"[a-fA-F0-9]{64}", key) for key in entries):
        raise ValueError("Expected a JSON array of 64-digit SHA-256 strings")
    return {key.lower() for key in entries}


def signature(text):
    examples = doctest.DocTestParser().get_examples(text)
    return tuple(e.source for e in examples), tuple(e.want for e in examples)


def review_queue(previous, current, accepted=None, *, compare_commands=False):
    old, old_skipped = scan(previous)
    new, new_skipped = scan(current)
    prior = {}
    if compare_commands:
        for text, locations in old.items():
            commands, outputs = signature(text)
            key = hashlib.sha256(text.encode("utf-8")).hexdigest()
            prior.setdefault(commands, []).append((outputs, key, locations))
    jobs = []
    for text, locations in new.items():
        body = text.encode("utf-8")
        digest = hashlib.sha256(body).hexdigest()
        if text in old and (accepted is None or digest in accepted):
            continue
        job = {"sha256": digest, "bytes": len(body), "locations": locations}
        if compare_commands:
            commands, outputs = signature(text)
            job["priorCommandMatches"] = [
                {"sha256": key, "expectedOutputMatches": previous_outputs == outputs, "locations": coords}
                for previous_outputs, key, coords in prior.get(commands, ())]
        jobs.append(job)
    return {"jobs": jobs, "unparseable": {"previous": old_skipped, "current": new_skipped}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path)
    parser.add_argument("current", type=Path)
    parser.add_argument("--accepted-digests", type=Path, metavar="JSON",
                        help="Reuse only prior example texts whose digests appear in this JSON array")
    parser.add_argument("--compare-commands", action="store_true",
                        help="Include prior blocks with identical ordered commands and compare expected outputs")
    args = parser.parse_args()
    try:
        accepted = read_accepted(args.accepted_digests) if args.accepted_digests is not None else None
        report = review_queue(args.previous, args.current, accepted, compare_commands=args.compare_commands)
        print(json.dumps(report, separators=(",", ":")))
    except (BadZipFile, OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
