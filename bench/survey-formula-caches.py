"""Inventory stored result elements for formula cells in the pinned XlsxWriter test archive."""
import argparse
import sys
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


WORKBOOK_RELATIONSHIPS = {
    NS: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "{http://purl.oclc.org/ooxml/spreadsheetml/main}": "http://purl.oclc.org/ooxml/officeDocument/relationships",
}


def survey(path, measure=False, measure_errors=False):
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
                workbook_data = corpus.read(name)
                with ZipFile(BytesIO(workbook_data)) as book:
                    if measure_errors:
                        measure_error_triage(book, workbook_data, totals)
                        continue
                    has_formula = False
                    has_error = False
                    for sheet in book.namelist():
                        if not re.fullmatch(r"xl/worksheets/[^/]+\.xml", sheet):
                            continue
                        xml = book.read(sheet)
                        cells = ElementTree.fromstring(xml).iterfind(f"{NS}sheetData/{NS}row/{NS}c")
                        if measure:
                            formulas = [cell for cell in cells if cell.find(NS + "f") is not None]
                            if formulas:
                                measure_sheet(book, workbook_data, sheet, xml, formulas, totals, name, examples)
                            continue
                        for cell in cells:
                            formula = cell.find(NS + "f")
                            if cell.get("t") == "e":
                                has_error = True
                                field = "storedErrorsWithFormulaElement" if formula is not None else "storedErrorsWithoutFormulaElement"
                                totals[field] += 1
                                examples.setdefault(field, {"workbook": name.split("/", 1)[1], "sheet": sheet,
                                                            "cell": cell.get("r"), "value": cell.findtext(NS + "v")})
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
                    if not measure:
                        totals["workbooksWithFormulaCells"] += has_formula
                        totals["workbooksWithStoredErrors"] += has_error
    return {"counts": dict(totals), "examples": examples}


def output_size(report):
    return len((json.dumps(report, indent=2) + "\n").encode("utf-8"))


def measure_error_triage(book, workbook_data, totals):
    index = workbook_errors(BytesIO(workbook_data))
    index_bytes = output_size(index)
    detail_bytes = 0
    expected = Counter()
    xml_bytes = 0
    for entry in book.infolist():
        if not re.fullmatch(r"xl/worksheets/[^/]+\.xml", entry.filename):
            continue
        xml_bytes += entry.file_size
        cells = ElementTree.fromstring(book.read(entry)).iterfind(f"{NS}sheetData/{NS}row/{NS}c")
        errors = sum(cell.get("t") == "e" for cell in cells)
        if errors:
            expected[entry.filename] = errors
    actual = {}
    for match in index["sheetsWithStoredErrors"]:
        detail = worksheet_errors(BytesIO(workbook_data), match["sheet"])
        count = detail["withFormulaElement"] + detail["withoutFormulaElement"]
        if count != match["storedErrors"]:
            raise ValueError("Error count differs between workbook and sheet lookups")
        actual[detail["member"]] = count
        detail_bytes += output_size(detail)
    if actual != dict(expected):
        raise ValueError("Error projection disagrees with raw worksheet grid")
    totals["worksheetXmlBytes"] += xml_bytes
    totals["indexJsonBytes"] += index_bytes
    totals["detailJsonBytes"] += detail_bytes
    totals["affectedSheets"] += len(actual)
    totals["workbooksWithErrors"] += bool(actual)
    totals["smallerWorkbooks"] += index_bytes + detail_bytes < xml_bytes
    if actual:
        totals["affectedWorkbookXmlBytes"] += xml_bytes
        totals["affectedWorkbookReportBytes"] += index_bytes + detail_bytes
        totals["smallerAffectedWorkbooks"] += index_bytes + detail_bytes < xml_bytes


def measure_sheet(book, workbook_data, sheet, xml, formulas, totals, name, examples):
    relationships = ElementTree.fromstring(book.read("xl/_rels/workbook.xml.rels"))
    workbook = ElementTree.fromstring(book.read("xl/workbook.xml"))
    rel_uri = WORKBOOK_RELATIONSHIPS[NS]
    sheet_ids = {r.get("Id") for r in relationships if r.get("Type") == rel_uri + "/worksheet"
                 and posixpath.normpath(posixpath.join("xl", r.attrib["Target"])).lstrip("/") == sheet}
    title, = [s.attrib["name"] for s in workbook.findall(f"{NS}sheets/{NS}sheet")
              if s.get("{" + rel_uri + "}id") in sheet_ids]
    totals["formulaSheets"] += 1
    totals["distinctSheetXmlBytes"] += len(xml)
    addresses = [cell.attrib["r"] for cell in formulas]
    batch = lookup(BytesIO(workbook_data), title, addresses)
    batch_bytes = output_size(batch)
    totals["batchedJsonBytes"] += batch_bytes
    if batch_bytes < len(xml):
        totals["smallerBatches"] += 1
    elif batch_bytes == len(xml):
        totals["equalBatches"] += 1
    else:
        totals["largerBatches"] += 1
        examples.setdefault("largerBatch", {"workbook": name.split("/", 1)[1], "sheet": sheet,
                                            "cells": len(addresses), "xmlBytes": len(xml),
                                            "batchBytes": batch_bytes})
    for cell in formulas:
        address = cell.attrib["r"]
        report = lookup(BytesIO(workbook_data), title, [address])
        selected = report["cells"][address]
        value = cell.find(NS + "v")
        if (selected != batch["cells"][address] or not selected["hasFormula"]
                or selected["formula"] != cell.find(NS + "f").text
                or selected["hasValueElement"] != (value is not None)
                or selected["rawValue"] != (value.text if value is not None else None)):
            raise ValueError(f"Single-cell evidence mismatch in {sheet} at {address}")
        size = output_size(report)
        totals["singleCellQueries"] += 1
        totals["fullXmlBytesAcrossQueries"] += len(xml)
        totals["selectedJsonBytesAcrossQueries"] += size
        totals["smallerQueries"] += size < len(xml)


def label_text(container, ns):
    # The plain text and formatted runs are cell content. Phonetic annotations are separate.
    parts = []
    for child in container:
        if child.tag == ns + "t":
            parts.append(child.text or "")
        elif child.tag == ns + "r":
            parts.extend(node.text or "" for node in child.findall(ns + "t"))
    return "".join(parts)


def resolve_shared_labels(book, rels, cells, ns, relationships):
    pending = {}
    for cell in cells:
        if cell and cell["type"] == "s":
            raw = cell["rawValue"]
            if not raw or not re.fullmatch("[0-9]+", raw):
                raise ValueError("invalid shared-string index in selected cell")
            pending.setdefault(int(raw), []).append(cell)
    if not pending:
        return
    tables = [r for r in rels if r.get("Type") == relationships + "/sharedStrings"
              and r.get("TargetMode", "Internal") == "Internal"]
    if len(tables) != 1:
        raise ValueError("expected one internal shared-string table")
    member = posixpath.normpath(posixpath.join("xl", tables[0].attrib["Target"])).lstrip("/")
    with book.open(member) as stream:
        events = ElementTree.iterparse(stream, events=("start", "end"))
        _, root = next(events)
        if root.tag != ns + "sst":
            raise ValueError("expected a shared-string table")
        index = 0
        for event, elem in events:
            if event == "end" and elem.tag == ns + "si":
                for cell in pending.pop(index, []):
                    cell["text"] = label_text(elem, ns)
                if not pending:
                    return
                index += 1
                root.clear()
    raise ValueError("selected shared-string index is outside the table")


def position(address):
    match = re.fullmatch(r"([A-Z]{1,3})([1-9][0-9]{0,6})", address)
    if match is None:
        raise ValueError(f"invalid cell address: {address}")
    letters, row = match.groups()
    column = 0
    for letter in letters:
        column = column * 26 + ord(letter) - ord("A") + 1
    if column > 16384 or int(row) > 1048576:
        raise ValueError(f"address outside worksheet bounds: {address}")
    return column, int(row)


def worksheet_cells(stream, ns):
    row_number = 0
    parents = []
    for event, row in ElementTree.iterparse(stream, events=("start", "end")):
        if event == "start":
            if not parents and row.tag != ns + "worksheet":
                raise ValueError("expected a worksheet XML root")
            parents.append(row)
            continue
        parents.pop()
        if row.tag != ns + "row" or len(parents) != 2 or parents[-1].tag != ns + "sheetData":
            continue
        row_number = int(row.get("r", row_number + 1))
        if not 1 <= row_number <= 1048576:
            raise ValueError("row outside worksheet bounds")
        column = 0
        for cell in row.findall(ns + "c"):
            address = cell.get("r")
            if address is None:
                column += 1
                if column > 16384:
                    raise ValueError("implicit cell outside worksheet bounds")
                letters = ""
                n = column
                while n:
                    n, digit = divmod(n - 1, 26)
                    letters = chr(ord("A") + digit) + letters
                address = f"{letters}{row_number}"
            else:
                column, _ = position(address)
            yield address, cell
        parents[-1].remove(row)


def workbook_layout(book):
    workbook = ElementTree.fromstring(book.read("xl/workbook.xml"))
    ns = workbook.tag.removesuffix("workbook")
    relationships = WORKBOOK_RELATIONSHIPS.get(ns)
    if relationships is None or workbook.tag != ns + "workbook":
        raise ValueError("unsupported workbook XML namespace")
    sheets = workbook.findall(f"{ns}sheets/{ns}sheet")
    rels = ElementTree.fromstring(book.read("xl/_rels/workbook.xml.rels"))
    return ns, relationships, sheets, rels


def sheet_relationship(sheet, relationships, rels):
    relation_id = sheet.attrib["{" + relationships + "}id"]
    matches = [r for r in rels if r.get("Id") == relation_id]
    if len(matches) != 1 or matches[0].get("TargetMode", "Internal") != "Internal":
        raise ValueError("sheet has no unique internal worksheet relationship")
    return matches[0]


def worksheet_member(relation, relationships):
    if relation.get("Type") != relationships + "/worksheet":
        raise ValueError("sheet has no unique internal worksheet relationship")
    return posixpath.normpath(posixpath.join("xl", relation.attrib["Target"])).lstrip("/")


def resolve_worksheet(book, sheet_name):
    ns, relationships, sheets, rels = workbook_layout(book)
    named = [sheet for sheet in sheets if sheet.get("name") == sheet_name]
    if len(named) != 1:
        raise ValueError(f"expected one sheet named {sheet_name!r}, found {len(named)}")
    member = worksheet_member(sheet_relationship(named[0], relationships, rels), relationships)
    return ns, relationships, rels, member


# Keep the histogram bounded even when a file has arbitrary strings in error cells.
CLASSIC_ERROR_CODES = frozenset(("#DIV/0!", "#N/A", "#NAME?", "#NULL!", "#NUM!", "#REF!", "#VALUE!"))


def scan_sheet_errors(book, ns, member, sheet_name, error_code=None):
    with_formula = 0
    without_formula = 0
    code_counts = Counter()
    examples = []
    with book.open(member) as stream:
        for address, cell in worksheet_cells(stream, ns):
            if cell.get("t") != "e":
                continue
            value = cell.findtext(ns + "v")
            if error_code is not None and value != error_code:
                continue
            has_formula = cell.find(ns + "f") is not None
            if has_formula:
                with_formula += 1
            else:
                without_formula += 1
            if value in CLASSIC_ERROR_CODES:
                code_counts[value] += 1
            elif value:
                code_counts["other"] += 1
            else:
                code_counts["missingValue"] += 1
            if len(examples) < 5:
                examples.append({"cell": address, "hasFormula": has_formula,
                                 "rawValue": value})
    return {"sheet": sheet_name, "member": member, "withFormulaElement": with_formula,
            "withoutFormulaElement": without_formula, "errorCodeCounts": dict(code_counts), "examples": examples,
            "omittedExamples": with_formula + without_formula - len(examples)}


def formula_entries(book, ns, member):
    with book.open(member) as stream:
        for address, cell in worksheet_cells(stream, ns):
            if cell.find(ns + "f") is not None:
                yield address, cell


def formula_cells(path, sheet_name):
    with ZipFile(path) as book:
        ns, _, _, member = resolve_worksheet(book, sheet_name)
        addresses = [address for address, _ in formula_entries(book, ns, member)]
    return {"sheet": sheet_name, "member": member, "addresses": addresses}


def formula_roster(path):
    with ZipFile(path) as book:
        ns, sheets, _ = worksheet_roster(book)
        return [[sheet["sheet"], address] for sheet in sheets
                for address, _ in formula_entries(book, ns, sheet["member"])]


def unique_reply_fields(pairs):
    fields = {}
    for name, value in pairs:
        if name in fields:
            raise ValueError(f"repeated formula reply field: {name}")
        fields[name] = value
    return fields


def check_formula_reply(path, reply):
    if not isinstance(reply, list):
        raise ValueError("expected an array of indexed formula answers")
    answers = {}
    for row in reply:
        if not isinstance(row, list) or len(row) != 2:
            raise ValueError("expected [index, [type, rawValue]]")
        index, answer = row
        if type(index) is not int or index < 1 or index in answers:
            raise ValueError(f"invalid or repeated formula index: {index!r}")
        if (not isinstance(answer, list) or len(answer) != 2 or not isinstance(answer[0], str)
                or (answer[1] is not None and not isinstance(answer[1], str))):
            raise ValueError(f"expected [type, rawValue] at index {index}")
        answers[index] = answer
    count = 0
    mismatches = []
    with ZipFile(path) as book:
        ns, sheets, _ = worksheet_roster(book)
        for sheet in sheets:
            for address, cell in formula_entries(book, ns, sheet["member"]):
                count += 1
                if count not in answers:
                    raise ValueError(f"missing formula index {count}")
                value = cell.find(ns + "v")
                expected = [cell.get("t", "n"), None if value is None else (value.text or "")]
                if answers[count] != expected:
                    mismatches.append({"index": count, "sheet": sheet["sheet"], "cell": address,
                                       "expected": expected, "received": answers[count]})
    if len(answers) > count:
        raise ValueError(f"formula index {max(answers)} exceeds roster length {count}")
    return {"checked": count, "correct": count - len(mismatches), "mismatches": mismatches}


def worksheet_errors(path, sheet_name, error_code=None):
    with ZipFile(path) as book:
        ns, _, _, member = resolve_worksheet(book, sheet_name)
        report = scan_sheet_errors(book, ns, member, sheet_name, error_code)
        if error_code is not None:
            report["errorCodeFilter"] = error_code
        return report


def worksheet_roster(book):
    ns, relationships, sheets, rels = workbook_layout(book)
    entries = []
    for index, sheet in enumerate(sheets, 1):
        relation = sheet_relationship(sheet, relationships, rels)
        if relation.get("Type") != relationships + "/worksheet":
            continue
        member = worksheet_member(relation, relationships)
        book.getinfo(member)
        entries.append({"sheet": sheet.attrib["name"], "member": member, "tabPosition": index,
                        "state": sheet.get("state", "visible")})
    return ns, entries, len(sheets) - len(entries)


def workbook_errors(path):
    matches = []
    with ZipFile(path) as book:
        ns, entries, skipped = worksheet_roster(book)
        for sheet in entries:
            result = scan_sheet_errors(book, ns, sheet["member"], sheet["sheet"])
            count = result["withFormulaElement"] + result["withoutFormulaElement"]
            if count:
                matches.append({"sheet": sheet["sheet"], "storedErrors": count})
    return {"worksheetsScanned": len(entries), "otherSheetsSkipped": skipped,
            "sheetsWithStoredErrors": matches}


def lookup(path, sheet_name, addresses):
    """Read selected worksheet cell records without evaluating formulas."""
    wanted = {address.upper(): None for address in addresses}
    if not wanted:
        raise ValueError("supply at least one A1-style cell address")
    positions = {address: position(address) for address in wanted}
    shared_masters = {}
    arrays = []
    with ZipFile(path) as book:
        ns, relationships, rels, member = resolve_worksheet(book, sheet_name)
        with book.open(member) as stream:
            for address, elem in worksheet_cells(stream, ns):
                formula = elem.find(ns + "f")
                if formula is not None and address:
                    kind = formula.get("t")
                    if kind == "shared" and formula.text and formula.get("si") is not None:
                        shared_masters.setdefault(formula.get("si"), []).append(
                            {"cell": address, "formula": formula.text, "ref": formula.get("ref")})
                    if kind == "array" and formula.get("ref"):
                        bounds = formula.get("ref").split(":")
                        if len(bounds) > 2:
                            raise ValueError("invalid array formula range")
                        arrays.append((position(bounds[0]), position(bounds[-1]),
                                       {"cell": address, "formula": formula.text, "ref": formula.get("ref")}))
                if address in wanted:
                    if wanted[address] is not None:
                        raise ValueError(f"duplicate worksheet cell {address}")
                    value = elem.find(ns + "v")
                    wanted[address] = {"present": True, "type": elem.get("t", "n"),
                                       "hasFormula": formula is not None,
                                       "formula": formula.text if formula is not None else None,
                                       "hasValueElement": value is not None,
                                       "rawValue": value.text if value is not None else None}
                    if formula is not None and formula.attrib:
                        wanted[address]["formulaAttributes"] = dict(formula.attrib)
                    if elem.get("t") == "inlineStr":
                        inline = elem.find(ns + "is")
                        wanted[address]["text"] = label_text(inline, ns) if inline is not None else None
        resolve_shared_labels(book, rels, wanted.values(), ns, relationships)
    for address, (col, row) in positions.items():
        record = wanted[address] or {"present": False}
        wanted[address] = record
        attrs = record.get("formulaAttributes", {})
        if attrs.get("t") == "shared" and record["formula"] is None:
            record["sharedFormulaMasters"] = shared_masters.get(attrs.get("si"), [])
        for (left, top), (right, bottom), master in arrays:
            if left <= col <= right and top <= row <= bottom and master["cell"] != address:
                record.setdefault("arrayFormulaMasters", []).append(master)
    return {"sheet": sheet_name, "member": member,
            "cells": wanted}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--measure-cells", action="store_true", help="measure one lookup per formula cell in the pinned archive")
    modes.add_argument("--measure-error-triage", action="store_true", help="compare worksheet XML with error indexes and sheet reports in the pinned archive")
    modes.add_argument("--check-formula-reply", type=Path, metavar="JSON",
                       help="check indexed [type, rawValue] answers against this workbook's formula roster")
    modes.add_argument("--formula-roster", action="store_true",
                       help="emit compact UTF-8 [worksheet, address] pairs in tab and worksheet order")
    modes.add_argument("--formula-cells", metavar="SHEET", help="list addresses containing a stored formula element in worksheet order")
    modes.add_argument("--cells", nargs="+", metavar="ARG", help="read a local XLSX: sheet name followed by cell addresses")
    modes.add_argument("--errors", metavar="SHEET", help="count stored error cells in one worksheet and show the first five")
    modes.add_argument("--worksheets", action="store_true", help="list worksheet titles, part paths, visibility and one-based tab positions")
    modes.add_argument("--error-sheets", action="store_true", help="locate worksheets containing stored error cells")
    parser.add_argument("--error-code", metavar="CODE", help="restrict --errors counts and examples to an exact stored code")
    parser.add_argument("--require-workbook-hash", action="store_true",
                        help="require a formula reply object with workbookSha256 and answers")
    args = parser.parse_args()
    if args.require_workbook_hash and args.check_formula_reply is None:
        parser.error("--require-workbook-hash requires --check-formula-reply")
    if args.error_code is not None and (args.errors is None or not args.error_code):
        parser.error("--error-code requires --errors SHEET and a nonempty code")
    try:
        if args.check_formula_reply is not None:
            reply = json.loads(args.check_formula_reply.read_text(encoding="utf-8-sig"),
                               object_pairs_hook=unique_reply_fields)
            if args.require_workbook_hash:
                if not isinstance(reply, dict) or not isinstance(reply.get("workbookSha256"), str) or "answers" not in reply:
                    raise ValueError("expected a reply object with workbookSha256 and answers")
                with args.archive.open("rb") as workbook:
                    if hashlib.file_digest(workbook, "sha256").hexdigest() != reply["workbookSha256"]:
                        raise ValueError("formula reply workbook SHA-256 differs from the assigned file")
                    workbook.seek(0)
                    report = check_formula_reply(workbook, reply["answers"])
            else:
                report = check_formula_reply(args.archive, reply)
        elif args.formula_roster:
            report = formula_roster(args.archive)
        elif args.worksheets:
            with ZipFile(args.archive) as book:
                _, entries, skipped = worksheet_roster(book)
            report = {"worksheets": entries, "otherSheetsSkipped": skipped}
        elif args.error_sheets:
            report = workbook_errors(args.archive)
        elif args.errors is not None:
            report = worksheet_errors(args.archive, args.errors, args.error_code)
        elif args.formula_cells is not None:
            report = formula_cells(args.archive, args.formula_cells)
        elif args.cells:
            report = lookup(args.archive, args.cells[0], args.cells[1:])
        else:
            report = survey(args.archive, args.measure_cells, args.measure_error_triage)
    except (OSError, ValueError, KeyError, BadZipFile, ElementTree.ParseError) as error:
        parser.exit(1, f"Cannot inspect archive: {error}\n")
    if args.formula_roster:
        packet = json.dumps(report, ensure_ascii=False, separators=(",", ":")) + "\n"
        sys.stdout.buffer.write(packet.encode("utf-8"))
    else:
        print(json.dumps(report, indent=2))
        if args.check_formula_reply is not None and report["mismatches"]:
            sys.exit(3)
