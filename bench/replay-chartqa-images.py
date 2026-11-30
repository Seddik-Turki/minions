"""Retrieve the exact public image inputs recorded in the ChartQA pilot receipt."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from urllib.parse import quote, urlencode
from urllib.request import urlopen

UPSTREAM = ("https://raw.githubusercontent.com/vis-nlp/ChartQA/"
            "044eabfc306abfe9340c5741f0093aefc5973d06/ChartQA%20Dataset/test")


def compare_pixels(name, data, upstream_name):
    from PIL import Image, ImageChops

    with urlopen(f"{UPSTREAM}/png/{quote(upstream_name)}", timeout=60) as response:
        original = response.read()
    with Image.open(BytesIO(original)) as source, Image.open(BytesIO(data)) as worker:
        if source.size != worker.size:
            print(name, "different dimensions", source.size, worker.size)
            return
        difference = ImageChops.difference(source.convert("RGBA"), worker.convert("RGBA"))
        red, green, blue, alpha = difference.split()
        any_channel = ImageChops.lighter(ImageChops.lighter(red, green), ImageChops.lighter(blue, alpha))
        total = source.width * source.height
        print(name, "byte-identical", original == data, "dimensions", source.size,
              "pixels with any RGBA difference", total - any_channel.histogram()[0], "of", total)


receipt = json.loads((Path(__file__).parent / "receipts/chartqa-pilot.json").read_text("utf-8"))
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--output", type=Path, help="Save the verified images in this new directory.")
parser.add_argument("--compare-pixels", action="store_true", help="Compare against pinned upstream PNGs using Pillow.")
args = parser.parse_args()
if args.compare_pixels:
    with urlopen(f"{UPSTREAM}/test_human.json", timeout=60) as response:
        questions = json.load(response)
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
    if args.compare_pixels:
        question = questions[row["row"]]
        if question["query"] != row["question"]:
            raise ValueError(f"Upstream question mismatch for {row['id']}")
        compare_pixels(name, data, question["imgname"])
    verified.append((name, data))
    print(name, len(data), digest)
if args.output:
    args.output.mkdir(parents=True, exist_ok=False)
    for name, data in verified:
        (args.output / name).write_bytes(data)
