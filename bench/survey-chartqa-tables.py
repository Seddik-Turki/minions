"""Check ChartQA table coverage and the pilot operands at a pinned upstream revision."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
import io
import json
from pathlib import Path
from urllib.parse import quote
from collections import Counter
from urllib.request import Request, urlopen

rev = "044eabfc306abfe9340c5741f0093aefc5973d06"
raw = f"https://raw.githubusercontent.com/vis-nlp/ChartQA/{rev}/ChartQA%20Dataset/test"
api = "https://api.github.com/repos/vis-nlp/ChartQA"

def read(url):
    with urlopen(Request(url, headers={"User-Agent": "minions-chartqa-replay"}), timeout=60) as response:
        return response.read().decode("utf-8-sig")

parser = argparse.ArgumentParser(description=__doc__)
scope = parser.add_mutually_exclusive_group()
scope.add_argument("--all-cells", action="store_true", help="Inspect every human-test CSV.")
scope.add_argument("--sample-cells", action="store_true", help="Inspect every tenth human-test chart by CSV filename.")
args = parser.parse_args()

entries = json.loads(read(f"{api}/contents/ChartQA%20Dataset/test?ref={rev}"))
tree_url = next(entry["git_url"] for entry in entries if entry["name"] == "tables")
tree = json.loads(read(tree_url))
assert tree["truncated"] is False
tables = {entry["path"] for entry in tree["tree"] if entry["type"] == "blob"}
questions = json.loads(read(f"{raw}/test_human.json"))
def filename(question):
    return Path(question["imgname"]).with_suffix(".csv").name

covered = [q for q in questions if filename(q) in tables]
print(f"{len(covered)}/{len(questions)} human test questions have a named CSV; "
      f"{len({q['imgname'] for q in covered})}/{len({q['imgname'] for q in questions})} distinct charts.")

receipt = json.loads((Path(__file__).parent / "receipts/chartqa-pilot.json").read_text("utf-8"))
verified = 0
for batch, extraction in zip(receipt["batches"], receipt["transcription"], strict=True):
    files = set()
    for row in batch["rows"]:
        q = questions[row["row"]]
        assert q["query"] == row["question"] and q["label"] in row["labels"]
        files.add(filename(q))
    assert len(files) == 1
    name = files.pop()
    rows = list(csv.reader(io.StringIO(read(f"{raw}/tables/{quote(name)}"))))
    header, body = rows[0], rows[1:]
    if name == "8127.csv":
        # Legend identification is from the pilot image, not encoded as a color in CSV.
        assert header == ["Entity", "Limit its military role", "Play a more active military role"]
        values = {year + " " + series: float(value)
                  for year, low, high in body for series, value in [("limit", low), ("active", high)]}
    else:
        values = {key: float(value) for key, value in body}
    assert values == dict(extraction["verifiedFromImage"]["values"])
    verified += len(values)
print(f"All {verified} pilot operands match the upstream tables.")

# Color mentions are a lexical proxy. Some questions can be answered without color.
import re
import math
from statistics import mean

colors = re.compile(r"\b(red|orange|yellow|green|blue|purple|pink|brown|black|white|gr[ae]y|cyan|teal)\b", re.I)
color_rows = [q for q in questions if colors.search(q["query"])]
print(f"Color-word matches: {len(color_rows)} questions, {len({q['imgname'] for q in color_rows})} charts.")

legend = json.loads((Path(__file__).parent / "receipts/chartqa-legends.json").read_text("utf-8"))
first, second = legend["legendReads"]
assert first["answer"] == "More"
records = list(csv.DictReader(io.StringIO(read(f"{raw}/tables/1366.csv"))))
values = {r["Entity"]: float(r[first["answer"]]) for r in records}
assert math.isnan(values["China"])
cell = legend["missingCell"]
assert int(cell["answer"]) == cell["visuallyVerified"] == 17
values["China"] = int(cell["answer"])
key = lambda image, text: next(q["label"] for q in questions if q["imgname"] == image and text in q["query"])
print("Mean after the visible missing cell is restored:", round(mean(values.values()), 1),
      "dataset label:", key("1366.png", "average"))

series = json.loads(second["answer"].strip().removeprefix("```json\n").removesuffix("\n```"))
assert series == {"green": "Top 25% of tweeters", "blue": "Bottom 75% of tweeters"}
records = list(csv.DictReader(io.StringIO(read(f"{raw}/tables/1392.csv"))))
low = {color: min(float(r[col]) for r in records) for color, col in series.items()}
print("Ratio of the two series minima:", low["green"] / low["blue"],
      "dataset label:", key("1392.png", "ratio"))

if args.sample_cells or args.all_cells:
    names = sorted({filename(q) for q in covered})
    if args.sample_cells:
        names = names[::10]

    def inspect_table(name):
        records = list(csv.reader(io.StringIO(read(f"{raw}/tables/{quote(name)}"))))
        header, rows = records[0], records[1:]
        markers = []
        short = extra = expected = 0
        for index, row in enumerate(rows, 1):
            expected += len(header) - 1
            short += max(0, len(header) - max(len(row), 1))
            extra += max(0, len(row) - len(header))
            for col, value in enumerate(row[1:len(header)], 1):
                if value.strip().casefold() in {"", "nan", "n/a", "null"}:
                    markers.append((index, header[col], value))
        return name, expected, short, extra, markers

    with ThreadPoolExecutor(max_workers=4) as workers:
        reports = list(workers.map(inspect_table, names))
    for name, expected, short, extra, markers in reports:
        if args.sample_cells and (short or extra or markers):
            print(name, {"short": short, "extra": extra, "markers": markers})
    print({"sampled_tables": len(reports), "expected_nonkey_cells": sum(r[1] for r in reports),
           "tables_with_markers": sum(bool(r[4]) for r in reports),
           "explicit_markers": sum(len(r[4]) for r in reports),
           "short_row_cells": sum(r[2] for r in reports), "extra_row_cells": sum(r[3] for r in reports)})

    print("Marker spellings:", dict(Counter(value for *_, markers in reports for _, _, value in markers)))
    absent = legend["absentPoint"]
    records = list(csv.DictReader(io.StringIO(read(f"{raw}/tables/{absent['chart']}.csv"))))
    record = next(row for row in records if row["Entity"] == absent["row"])
    assert math.isnan(float(record[absent["column"]]))
    assert json.loads(absent["answer"]) is None
