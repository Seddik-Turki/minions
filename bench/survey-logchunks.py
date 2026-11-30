"""Measure fixed keyword windows against unique, exact human-labeled CI log chunks."""
import argparse
from collections import Counter
import hashlib
from pathlib import Path
import re
import xml.etree.ElementTree as ET
from zipfile import ZipFile

FAILURE = re.compile(r"\b(?:error|failed|failure|exception|fatal|panic)\b", re.I)


SGR = re.compile(r"\x1b\[[0-9;:]*m")


def display_line(line):
    """Ignore terminal colors and outer horizontal padding, retaining one source line."""
    return SGR.sub("", line).strip(" \t")


def survey(path, display=False):
    if hashlib.md5(path.read_bytes()).hexdigest() != "aafa45079bdae44e340f4474ca5c4340":
        raise ValueError("Expected LogChunks 1.0.0 from Zenodo record 3632351")
    counts = Counter()
    with ZipFile(path) as archive:
        for name in sorted(archive.namelist()):
            if not (name.startswith("LogChunks/build-failure-reason/") and name.endswith(".xml")):
                continue
            for example in ET.fromstring(archive.read(name)).findall("Example"):
                counts["annotations"] += 1
                filename = "LogChunks/logs/" + example.findtext("Log")
                try:
                    lines = archive.read(filename).decode("utf-8", errors="replace").splitlines()
                except KeyError:
                    counts["missing_log"] += 1
                    continue
                gold = (example.findtext("Chunk") or "").splitlines()
                if not gold:
                    counts["empty_annotation"] += 1
                    continue
                comparable = lines
                if display:
                    comparable = [display_line(line) for line in lines]
                    gold = [display_line(line) for line in gold]
                starts = [i for i, line in enumerate(comparable)
                          if line == gold[0] and comparable[i:i + len(gold)] == gold]
                if len(starts) != 1:
                    counts["ambiguous" if starts else "no_exact_match"] += 1
                    continue
                counts["scorable"] += 1
                counts["log_lines"] += len(lines)
                hits = [i for i, line in enumerate(lines) if FAILURE.search(line)]
                # Fixed search budget independent of annotation text and position.
                selected = {j for i in hits[:3] + hits[-3:]
                            for j in range(max(0, i - 2), min(len(lines), i + 3))}
                target = set(range(starts[0], starts[0] + len(gold)))
                counts["lines_returned"] += len(selected)
                counts["any_gold_line"] += bool(target & selected)
                counts["whole_gold_chunk"] += target <= selected
                tail = set(range(max(0, len(lines) - 20), len(lines)))
                for label, candidates in (("tail", tail), ("combined", selected | tail)):
                    counts[f"{label}_lines_returned"] += len(candidates)
                    counts[f"{label}_any_gold_line"] += bool(target & candidates)
                    counts[f"{label}_whole_gold_chunk"] += target <= candidates
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--display", action="store_true",
                        help="compare lines ignoring SGR colors and outer spaces/tabs")
    args = parser.parse_args()
    for key, value in sorted(survey(args.archive, args.display).items()):
        print(f"{key}: {value}")
