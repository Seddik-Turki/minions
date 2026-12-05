"""Locate Table 1 in the pinned Qasper vision trial and recompute its comparison."""
import argparse
from decimal import Decimal
import hashlib
import json
from pathlib import Path

import pymupdf


def group_scores(cells):
    labels, values = cells
    return [(label, Decimal(value)) for label, value in
            zip(labels.splitlines(), values.splitlines(), strict=True)]


def replay(pdf):
    receipt = json.loads((Path(__file__).parent / "receipts/qasper-table-grouped-vision.json").read_bytes())
    if hashlib.sha256(pdf.read_bytes()).hexdigest() != receipt["pdfSha256"]:
        raise ValueError("PDF differs from the benchmark receipt")
    caption = "Table 1: Results on the test set."
    with pymupdf.open(pdf) as document:
        hits = [(page.number, box) for page in document for box in page.search_for(caption)]
        if len(hits) != 1:
            raise ValueError(f"Expected one caption, found {len(hits)}")
        page_index, caption_box = hits[0]
        page = document[page_index]
        tables = [table for table in page.find_tables().tables
                  if table.bbox[3] <= caption_box.y0
                  and table.bbox[0] <= caption_box.x0 <= table.bbox[2]]
        if len(tables) != 1:
            raise ValueError(f"Expected one table above caption, found {len(tables)}")
        cells = tables[0].extract()
    if len(cells) != 4 or cells[0][0] != "Method" or "".join(cells[0][1].split()) != "averageF1" or cells[2][0] != "This work":
        raise ValueError("Unexpected table headers or group layout")
    prior, new = group_scores(cells[1]), group_scores(cells[3])
    previous, best = (max(group, key=lambda row: row[1]) for group in (prior, new))
    return {"page": page_index + 1, "baselines": [label for label, _ in prior],
            "previousBest": previous, "bestNew": best, "gainPoints": best[1] - previous[1]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(replay(args.pdf), default=str, indent=2))
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
