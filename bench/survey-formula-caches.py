"""Inventory stored result elements for formula cells in the pinned XlsxWriter test archive."""
import argparse
from collections import Counter
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import posixpath
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile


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


def label_text(container):
    # The plain text and formatted runs are cell content. Phonetic annotations are separate.
    parts = []
    for child in container:
        if child.tag == NS + "t":
            parts.append(child.text or "")
        elif child.tag == NS + "r":
            parts.extend(node.text or "" for node in child.findall(NS + "t"))
    return "".join(parts)


def resolve_shared_labels(book, rels, cells):
    pending = {}
    for cell in cells:
        if cell and cell["type"] == "s":
            raw = cell["rawValue"]
            if not raw or not re.fullmatch("[0-9]+", raw):
                raise ValueError("invalid shared-string index in selected cell")
            pending.setdefault(int(raw), []).append(cell)
    if not pending:
        return
    tables = [r for r in rels if r.get("Type", "").endswith("/sharedStrings")
              and r.get("TargetMode", "Internal") == "Internal"]
    if len(tables) != 1:
        raise ValueError("expected one internal shared-string table")
    member = posixpath.normpath(posixpath.join("xl", tables[0].attrib["Target"])).lstrip("/")
    with book.open(member) as stream:
        events = ElementTree.iterparse(stream, events=("start", "end"))
        _, root = next(events)
        if root.tag != NS + "sst":
            raise ValueError("expected a shared-string table")
        index = 0
        for event, elem in events:
            if event == "end" and elem.tag == NS + "si":
                for cell in pending.pop(index, []):
                    cell["text"] = label_text(elem)
                if not pending:
                    return
                index += 1
                root.clear()
    raise ValueError("selected shared-string index is outside the table")


def lookup(path, sheet_name, addresses):
    """Read selected worksheet cell records without evaluating formulas."""
    wanted = {address.upper(): None for address in addresses}
    if not wanted or any(not re.fullmatch(r"[A-Z]{1,3}[1-9][0-9]{0,6}", a) for a in wanted):
        raise ValueError("supply at least one A1-style cell address")
    for address in wanted:
        column, row = re.fullmatch(r"([A-Z]+)([0-9]+)", address).groups()
        if (len(column) == 3 and column > "XFD") or int(row) > 1048576:
            raise ValueError(f"address outside worksheet bounds: {address}")
    with ZipFile(path) as book:
        workbook = ElementTree.fromstring(book.read("xl/workbook.xml"))
        sheets = [s for s in workbook.findall(f"{NS}sheets/{NS}sheet") if s.get("name") == sheet_name]
        if len(sheets) != 1:
            raise ValueError(f"expected one sheet named {sheet_name!r}, found {len(sheets)}")
        relation_id = sheets[0].get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
        rels = ElementTree.fromstring(book.read("xl/_rels/workbook.xml.rels"))
        matches = [r for r in rels if r.get("Id") == relation_id and r.get("Type", "").endswith("/worksheet")
                   and r.get("TargetMode", "Internal") == "Internal"]
        if len(matches) != 1:
            raise ValueError("sheet has no unique internal worksheet relationship")
        member = posixpath.normpath(posixpath.join("xl", matches[0].attrib["Target"])).lstrip("/")
        with book.open(member) as stream:
            for _, elem in ElementTree.iterparse(stream, events=("end",)):
                if elem.tag == NS + "c":
                    address = elem.get("r")
                    if address in wanted:
                        if wanted[address] is not None:
                            raise ValueError(f"duplicate worksheet cell {address}")
                        formula, value = elem.find(NS + "f"), elem.find(NS + "v")
                        wanted[address] = {"present": True, "type": elem.get("t", "n"),
                                           "hasFormula": formula is not None,
                                           "formula": formula.text if formula is not None else None,
                                           "hasValueElement": value is not None,
                                           "rawValue": value.text if value is not None else None}
                        if elem.get("t") == "inlineStr":
                            inline = elem.find(NS + "is")
                            wanted[address]["text"] = label_text(inline) if inline is not None else None
                    elem.clear()
                elif elem.tag == NS + "row":
                    elem.clear()
        resolve_shared_labels(book, rels, wanted.values())
    return {"sheet": sheet_name, "member": member,
            "cells": {a: record or {"present": False} for a, record in wanted.items()}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--cells", nargs="+", metavar="ARG", help="read a local XLSX: sheet name followed by cell addresses")
    args = parser.parse_args()
    try:
        report = lookup(args.archive, args.cells[0], args.cells[1:]) if args.cells else survey(args.archive)
    except (OSError, ValueError, KeyError, BadZipFile, ElementTree.ParseError) as error:
        parser.exit(1, f"Cannot inspect archive: {error}\n")
    print(json.dumps(report, indent=2))
