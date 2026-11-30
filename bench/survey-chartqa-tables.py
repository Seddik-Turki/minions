"""Check ChartQA table coverage and the pilot operands at a pinned upstream revision."""
import csv
import io
import json
from pathlib import Path
from urllib.request import Request, urlopen

rev = "044eabfc306abfe9340c5741f0093aefc5973d06"
raw = f"https://raw.githubusercontent.com/vis-nlp/ChartQA/{rev}/ChartQA%20Dataset/test"
api = "https://api.github.com/repos/vis-nlp/ChartQA"

def read(url):
    with urlopen(Request(url, headers={"User-Agent": "minions-chartqa-replay"}), timeout=60) as response:
        return response.read().decode("utf-8-sig")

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
    rows = list(csv.reader(io.StringIO(read(f"{raw}/tables/{name}"))))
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
