"""Inventory stored result elements for formula cells in the pinned XlsxWriter test archive."""
import argparse
from collections import Counter
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
from xml.etree import ElementTree
from zipfile import ZipFile


SHA256 = "40e8962e3a492b6507f1f897d26b0e60df95cc102c6aac776285a9c24b8d0bcf"
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def survey(path):
    totals = Counter()
    examples = {}
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != SHA256:
            raise ValueError("XlsxWriter archive SHA-256 mismatch")
        stream.seek(0)
        with ZipFile(stream) as corpus:
            for name in corpus.namelist():
                if not name.endswith(".xlsx"):
                    continue
                totals["workbooks"] += 1
                with ZipFile(BytesIO(corpus.read(name))) as book:
                    has_formula = False
                    for sheet in book.namelist():
                        if not re.fullmatch(r"xl/worksheets/[^/]+\.xml", sheet):
                            continue
                        cells = ElementTree.fromstring(book.read(sheet)).iter(NS + "c")
                        for cell in cells:
                            formula = cell.find(NS + "f")
                            if formula is None:
                                continue
                            has_formula = True
                            result = cell.find(NS + "v")
                            if result is None:
                                kind = "missingValueElement"
                            elif not result.text:
                                kind = "emptyValueElement"
                            elif cell.get("t", "n") == "n" and result.text == "0":
                                kind = "literalNumericZero"
                            else:
                                kind = "otherStoredValue"
                            totals[kind] += 1
                            totals["formulaCells"] += 1
                            if kind not in examples:
                                examples[kind] = {"workbook": name.split("/", 1)[1], "sheet": sheet,
                                                  "cell": cell.get("r"), "formula": formula.text,
                                                  "value": result.text if result is not None else None}
                    totals["workbooksWithFormulaCells"] += has_formula
    return {"counts": dict(totals), "examples": examples}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    print(json.dumps(survey(args.archive), indent=2))
