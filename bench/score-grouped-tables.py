"""Render or score synthetic grouped-header tables; rendering requires Pillow."""
import hashlib
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FIELDS = ["before_read", "before_write", "after_read", "after_write"]
ROWS = ["Alpha", "Bravo", "Cedar", "Delta", "Echo", "Frost", "Grove", "Hazel"]

def fixture(page):
    rng = random.Random(840 + page)
    data = {}
    for i, row in enumerate(ROWS):
        values = [str(rng.randrange(100, 1000) / 10) for _ in FIELDS]
        values[(i + page) % 4] = None
        if i % 3 == 1:
            values[(i + page + 1) % 4] = "0.0"
        data[row] = dict(zip(FIELDS, values))
    return data

def render(page):
    from PIL import Image, ImageDraw, ImageFont
    image = Image.new("RGB", (720, 400), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=22)
    def label(x, y, value):
        draw.text((x, y), value, fill="black", font=font)
    for x, group in [(215, "Before"), (482, "After")]:
        label(x, 7, group)
    label(18, 47, "Service")
    for j, name in enumerate(["Read", "Write"] * 2):
        label(165 + j * 135, 47, name)
    for i, (row, values) in enumerate(fixture(page).items()):
        y = 88 + 38 * i
        draw.line((10, y - 5, 705, y - 5), fill="#aaaaaa")
        label(18, y, row)
        for j, value in enumerate(values.values()):
            if value is not None:
                label(165 + j * 135, y, value)
    for x in [145, 415, 695]:
        draw.line((x, 4, x, 389), fill="#555555")
    image.save(ROOT / "fixtures" / f"grouped-table-{page}.png")

def degrade(page):
    from io import BytesIO
    from PIL import Image, ImageFilter
    path = ROOT / "fixtures" / f"grouped-table-{page}.png"
    with Image.open(path) as image:
        small = image.resize((360, 200), Image.Resampling.LANCZOS)
        tilted = small.rotate(2, Image.Resampling.BICUBIC, fillcolor="white")
        blurred = tilted.filter(ImageFilter.GaussianBlur(0.45))
        buffer = BytesIO()
        blurred.save(buffer, "JPEG", quality=35)
        buffer.seek(0)
        with Image.open(buffer) as compressed:
            compressed.save(path.with_name(f"grouped-table-degraded-{page}.png"))

if "--prepare-ocr" in sys.argv:
    from PIL import Image
    output = Path(sys.argv[sys.argv.index("--prepare-ocr") + 1])
    output.mkdir(exist_ok=True, parents=True)
    for page in (1, 2):
        with Image.open(ROOT / "fixtures" / f"grouped-table-degraded-{page}.png") as source:
            for mode in ("enlarged", "straightened", "both"):
                image = source
                if mode in ("enlarged", "both"):
                    image = image.resize((1080, 600), Image.Resampling.LANCZOS)
                if mode in ("straightened", "both"):
                    image = image.rotate(-2, Image.Resampling.BICUBIC, fillcolor="white")
                image.save(output / f"{mode}-{page}.png")
elif "--degrade" in sys.argv:
    for page in [1, 2]:
        degrade(page)
elif "--render" in sys.argv:
    for page in [1, 2]:
        render(page)
else:
    suffix = "-degraded" if "--degraded" in sys.argv else ""
    receipt = json.loads((ROOT / "receipts" / f"grouped-tables{suffix}.json").read_text())
    assert len(receipt["pages"]) == 2
    for page, trial in enumerate(receipt["pages"], 1):
        png = ROOT / "fixtures" / f"grouped-table{suffix}-{page}.png"
        if hashlib.sha256(png.read_bytes()).hexdigest() != trial["pngSha256"]:
            raise ValueError("Image differs from trial input")
        expected = fixture(page)
        answer = trial["answer"]
        if set(answer) != set(expected) or any(set(row) != set(FIELDS) for row in answer.values()):
            raise ValueError("Row or field identity mismatch")
        errors = [(row, field) for row in ROWS for field in FIELDS
                  if answer[row][field] != expected[row][field]]
        print(json.dumps({"page": page, "cells": 32, "errors": errors}))
    for trial in receipt.get("ocr", []):
        expected = fixture(trial["page"])
        cells = trial["cells"]
        assert len(cells) == 8 and all(len(row) == 4 for row in cells)
        errors = [(r, f) for i,r in enumerate(ROWS) for j,f in enumerate(FIELDS)
                  if cells[i][j] != expected[r][f]]
        print(json.dumps({"ocr": trial["variant"], "page": trial["page"], "errors": errors}))
