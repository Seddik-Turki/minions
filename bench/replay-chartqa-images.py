"""Retrieve the exact public image inputs recorded in the ChartQA pilot receipt."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

receipt = json.loads((Path(__file__).parent / "receipts/chartqa-pilot.json").read_text("utf-8"))
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--output", type=Path, help="Save the verified images in this new directory.")
args = parser.parse_args()
verified = []
for batch in receipt["batches"]:
    row = batch["rows"][0]
    query = urlencode({key: receipt[key] for key in ("dataset", "config", "split")} |
                      {"offset": row["row"], "length": 1})
    with urlopen("https://datasets-server.huggingface.co/rows?" + query, timeout=60) as response:
        item = json.load(response)["rows"][0]
    if item["row_idx"] != row["row"] or item["row"]["query"] != row["question"]:
        raise ValueError(f"Dataset row changed for {row['id']}")
    with urlopen(item["row"]["image"]["src"], timeout=60) as response:
        data = response.read()
    digest = sha256(data).hexdigest()
    if digest != batch["imageSha256"]:
        raise ValueError(f"Image digest mismatch for {row['id']}")
    extension = "png" if data.startswith(b"\x89PNG\r\n\x1a\n") else "jpg" if data.startswith(b"\xff\xd8\xff") else None
    if not extension:
        raise ValueError(f"Unknown image format for {row['id']}")
    name = f"row-{row['row']}.{extension}"
    verified.append((name, data))
    print(name, len(data), digest)
if args.output:
    args.output.mkdir(parents=True, exist_ok=False)
    for name, data in verified:
        (args.output / name).write_bytes(data)
