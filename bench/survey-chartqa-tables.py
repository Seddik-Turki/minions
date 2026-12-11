"""Check ChartQA table coverage and the pilot operands at a pinned upstream revision."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
from hashlib import sha256
import re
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

def check(condition, message):
    if not condition:
        raise ValueError(message)


MISSING = {"", "nan", "n/a", "null"}


def open_table(path, expected_digest):
    if expected_digest is None:
        return path.open(encoding="utf-8-sig", newline="")
    raw = path.read_bytes()
    check(sha256(raw).hexdigest() == expected_digest.lower(), "Table SHA-256 differs")
    return io.StringIO(raw.decode("utf-8-sig"), newline="")


def cell_review_queue(path, expected_digest=None):
    with open_table(path, expected_digest) as stream:
        rows = (row for row in csv.reader(stream, strict=True) if row)
        header = next(rows, [])
        check(len(header) >= 2, "Expected an entity column and at least one series")
        cells = []
        width_issues = []
        for index, row in enumerate(rows, 1):
            if len(row) != len(header):
                width_issues.append(dict(dataRow=index, columns=len(row)))
            for column, series in enumerate(header[1:], 2):
                value = row[column - 1] if column <= len(row) else None
                if value is None or value.strip().casefold() in MISSING:
                    cells.append(dict(dataRow=index, column=column, entity=row[0],
                                      series=series, raw=value))
    return dict(table=path.name, header=header, widthIssues=width_issues, cells=cells)


def read_entity_row(path, entity, data_row=None, expected_digest=None):
    with open_table(path, expected_digest) as stream:
        rows = (row for row in csv.reader(stream, strict=True) if row)
        header = next(rows, [])
        check(len(header) >= 2, "Expected an entity column and at least one series")
        match = None
        for index, row in enumerate(rows, 1):
            if data_row is not None:
                if index != data_row:
                    continue
                check(row[0] == entity, f"Data row {index} has entity {row[0]!r}, expected {entity!r}")
            if row[0] != entity:
                continue
            check(match is None, f"Multiple rows for entity {entity!r}")
            check(len(row) == len(header), f"Unexpected column count on data row {index}")
            match = dict(table=path.name, dataRow=index, header=header, values=row)
            if data_row is not None:
                return match
        if data_row is not None:
            raise ValueError(f"Data row {data_row} is outside the table")
        check(match is not None, f"No row for entity {entity!r}")
        return match


parser = argparse.ArgumentParser(description=__doc__)
scope = parser.add_mutually_exclusive_group()
scope.add_argument("--all-cells", action="store_true", help="Inspect every human-test CSV.")
scope.add_argument("--sample-cells", action="store_true", help="Inspect every tenth human-test chart by CSV filename.")
scope.add_argument("--cell-review-queue", type=Path, metavar="TABLE.csv",
                   help="List missing series cells and row width issues in one local CSV, without network access.")
scope.add_argument("--read-row", nargs=2, metavar=("TABLE.csv", "ENTITY"),
                   help="Return the unique exact entity row with ordered headers and original cell strings, offline.")
projection = parser.add_mutually_exclusive_group()
projection.add_argument("--series", metavar="HEADING",
                        help="With --read-row, select a series by its unique exact heading.")
projection.add_argument("--column", type=int, metavar="N",
                    help="With --read-row, return just the cited series cell (one-based column, 2 or greater).")
parser.add_argument("--at-data-row", type=int, metavar="N",
                    help="Select the one-based nonempty data record and verify its first column matches ENTITY.")
parser.add_argument("--expect-table-sha256", metavar="HEX",
                    help="Verify the original CSV bytes before reading a row or listing cells for review.")
args = parser.parse_args()
if args.series is not None and not args.read_row:
    parser.error("--series requires --read-row")
if args.column is not None and (not args.read_row or args.column < 2):
    parser.error("--column requires --read-row and a series column number of at least 2")
if args.expect_table_sha256 is not None:
    if not (args.read_row or args.cell_review_queue):
        parser.error("--expect-table-sha256 requires --read-row or --cell-review-queue")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", args.expect_table_sha256):
        parser.error("Expected a 64-digit hexadecimal table SHA-256")
if args.at_data_row is not None and (not args.read_row or args.at_data_row < 1):
    parser.error("--at-data-row requires --read-row and a positive row number")
if args.cell_review_queue is not None or args.read_row:
    try:
        if args.read_row:
            filename, entity = args.read_row
            report = read_entity_row(Path(filename), entity, args.at_data_row, args.expect_table_sha256)
            if args.column is not None or args.series is not None:
                header, values = report["header"], report["values"]
                if args.series is not None:
                    positions = [i for i in range(1, len(header)) if header[i] == args.series]
                    check(positions, f"No series with heading {args.series!r}")
                    check(len(positions) == 1, f"Multiple series with heading {args.series!r}; use --column")
                    index = positions[0]
                else:
                    check(args.column <= len(header), f"Column {args.column} exceeds table width {len(header)}")
                    index = args.column - 1
                report = dict(table=report["table"], dataRow=report["dataRow"], column=index + 1,
                              entity=values[0], series=header[index], raw=values[index])
        else:
            report = cell_review_queue(args.cell_review_queue, args.expect_table_sha256)
    except (OSError, ValueError, csv.Error) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(report, separators=(",", ":")))
    raise SystemExit(0)

entries = json.loads(read(f"{api}/contents/ChartQA%20Dataset/test?ref={rev}"))
tree_url = next(entry["git_url"] for entry in entries if entry["name"] == "tables")
tree = json.loads(read(tree_url))
check(tree["truncated"] is False, "Incomplete upstream chart table tree")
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
    check(extraction["questionRows"] == [row["row"] for row in batch["rows"]],
          "Transcription refers to a different set of questions")
    answer = extraction["answer"].strip().removeprefix("```json\n").removesuffix("\n```")
    check(json.loads(answer) == extraction["verifiedFromImage"],
          "Raw worker transcription differs from the verified image reading")
    files = set()
    for row in batch["rows"]:
        q = questions[row["row"]]
        check(q["query"] == row["question"] and q["label"] in row["labels"], "Question text or expected label differs from upstream")
        files.add(filename(q))
    check(len(files) == 1, "Question batch must refer to exactly one table")
    name = files.pop()
    rows = list(csv.reader(io.StringIO(read(f"{raw}/tables/{quote(name)}"))))
    header, body = rows[0], rows[1:]
    if name == "8127.csv":
        # Legend identification is from the pilot image, not encoded as a color in CSV.
        check(header == ["Entity", "Limit its military role", "Play a more active military role"], "Unexpected series headings for chart 8127")
        values = {year + " " + series: float(value)
                  for year, low, high in body for series, value in [("limit", low), ("active", high)]}
    else:
        values = {key: float(value) for key, value in body}
    check(values == dict(extraction["verifiedFromImage"]["values"]), "Transcribed values differ from upstream CSV")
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
check(first["answer"] == "More", "Unexpected legend answer for chart 1366")
records = list(csv.DictReader(io.StringIO(read(f"{raw}/tables/1366.csv"))))
values = {r["Entity"]: float(r[first["answer"]]) for r in records}
check(math.isnan(values["China"]), "Expected a missing value for China")
cell = legend["missingCell"]
check(int(cell["answer"]) == cell["visuallyVerified"] == 17, "Restored value differs from the verified chart cell")
values["China"] = int(cell["answer"])
key = lambda image, text: next(q["label"] for q in questions if q["imgname"] == image and text in q["query"])
print("Mean after the visible missing cell is restored:", round(mean(values.values()), 1),
      "dataset label:", key("1366.png", "average"))

series = json.loads(second["answer"].strip().removeprefix("```json\n").removesuffix("\n```"))
check(series == {"green": "Top 25% of tweeters", "blue": "Bottom 75% of tweeters"}, "Legend colors do not match the verified series")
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
                if value.strip().casefold() in MISSING:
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
    check(math.isnan(float(record[absent["column"]])), "Expected the selected table cell to be missing")
    check(json.loads(absent["answer"]) is None, "Expected a null answer for the absent chart point")
