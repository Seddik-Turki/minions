import importlib.util
from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location("formula_caches", Path(__file__).with_name("survey-formula-caches.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class FormulaLookupTest(unittest.TestCase):
    def test_bound_reply_rejects_repeated_fields_before_scoring(self):
        import hashlib
        import json
        import subprocess
        import sys

        with tempfile.TemporaryDirectory() as scratch:
            path = Path(scratch) / "empty.xlsx"
            with ZipFile(path, "w") as book:
                book.writestr("xl/workbook.xml", f'<workbook xmlns="{module.NS[1:-1]}"><sheets/></workbook>')
                book.writestr("xl/_rels/workbook.xml.rels", "<Relationships/>")
            digest = json.dumps(hashlib.sha256(path.read_bytes()).hexdigest())
            reply = path.with_suffix(".json")
            command = [sys.executable, module.__file__, str(path), "--check-formula-reply",
                       str(reply), "--require-workbook-hash"]
            valid = '"workbookSha256":' + digest + ',"answers":[]'
            reply.write_text("{" + valid + "}", encoding="utf-8")
            report = json.loads(subprocess.check_output(command))
            self.assertEqual(report, {"checked": 0, "correct": 0, "mismatches": []})
            for extra, field in [('"workbookSha256":"wrong"', "workbookSha256"),
                                 ('"answers":[1]', "answers"), ('"answers":[]', "answers")]:
                for fields in [extra + "," + valid, valid + "," + extra]:
                    with self.subTest(fields=fields):
                        reply.write_text("{" + fields + "}", encoding="utf-8")
                        run = subprocess.run(command, capture_output=True, text=True)
                        self.assertEqual(run.returncode, 1)
                        self.assertEqual(run.stdout, "")
                        self.assertIn("repeated formula reply field: " + field, run.stderr)

    def test_error_type_and_formula_presence_are_independent(self):
        from hashlib import sha256
        from io import BytesIO
        from unittest.mock import patch

        workbook = BytesIO()
        with ZipFile(workbook, "w") as book:
            book.writestr("xl/worksheets/sheet1.xml", f'<worksheet xmlns="{module.NS[1:-1]}"><sheetData><row>'
                          '<c r="A1" t="e"><f>NA()</f><v>#N/A</v></c>'
                          '<c r="B1" t="e"><v>#N/A</v></c>'
                          '<c r="C1" t="inlineStr"><is><t>#N/A</t></is></c>'
                          '</row></sheetData></worksheet>')
        with tempfile.TemporaryDirectory() as scratch:
            archive = Path(scratch) / "fixtures.zip"
            with ZipFile(archive, "w") as corpus:
                corpus.writestr("source/sample.xlsx", workbook.getvalue())
            with patch.object(module, "SHA256", sha256(archive.read_bytes()).hexdigest()):
                counts = module.survey(archive)["counts"]
        self.assertEqual(counts["workbooksWithStoredErrors"], 1)
        self.assertEqual(counts["storedErrorsWithFormulaElement"], 1)
        self.assertEqual(counts["storedErrorsWithoutFormulaElement"], 1)

    def test_error_examples_are_bounded_independently_of_counts(self):
        from io import BytesIO
        ns = module.NS[1:-1]
        rel = module.WORKBOOK_RELATIONSHIPS[module.NS]
        stream = BytesIO()
        with ZipFile(stream, "w") as book:
            book.writestr("xl/workbook.xml", f'<workbook xmlns="{ns}" xmlns:r="{rel}"><sheets>'
                          '<sheet name="Q" r:id="q"/></sheets></workbook>')
            book.writestr("xl/_rels/workbook.xml.rels", f'<Relationships><Relationship Id="q" '
                          f'Type="{rel}/worksheet" Target="/xl/worksheets/q.xml"/></Relationships>')
            rows = '<c t="inlineStr"><is><t>#N/A</t></is></c>' + '<c t="e"><v>#N/A</v></c>' * 5
            book.writestr("xl/worksheets/q.xml", f'<worksheet xmlns="{ns}"><sheetData><row>{rows}'
                          '<c t="e"><f>NA()</f><v>#REF!</v></c><c t="e"><v>#SPILL!</v></c>'
                          '<c t="e"/><c t="e"><v/></c></row></sheetData></worksheet>')
        result = module.worksheet_errors(stream, "Q")
        self.assertEqual((result["withFormulaElement"], result["withoutFormulaElement"]), (1, 8))
        self.assertEqual(result["errorCodeCounts"], {"#N/A": 5, "#REF!": 1, "other": 1, "missingValue": 2})
        self.assertEqual([item["cell"] for item in result["examples"]], ["B1", "C1", "D1", "E1", "F1"])
        self.assertEqual(result["omittedExamples"], 4)
        filtered = module.worksheet_errors(stream, "Q", "#REF!")
        self.assertEqual(filtered["errorCodeFilter"], "#REF!")
        self.assertEqual(filtered["examples"], [{"cell": "G1", "hasFormula": True, "rawValue": "#REF!"}])
        self.assertEqual(filtered["errorCodeCounts"], {"#REF!": 1})
        self.assertEqual((filtered["withFormulaElement"], filtered["withoutFormulaElement"], filtered["omittedExamples"]), (1, 0, 0))
        self.assertEqual(module.worksheet_errors(stream, "Q", "#SPILL!")["examples"][0]["cell"], "H1")
        self.assertEqual(module.worksheet_errors(stream, "Q", "#REF")["examples"], [])

    def test_extension_rows_do_not_count_or_shift_implicit_addresses(self):
        from io import BytesIO
        ns = module.NS
        extra = '<extLst><ext uri="fixture"><sheetData><row r="40"><c t="e"/></row></sheetData></ext></extLst>'
        xml = (f'<worksheet xmlns="{ns[1:-1]}">{extra}<sheetData><row><c/></row>'
               f'{extra}<row><c/></row></sheetData>{extra}</worksheet>')
        values = [(address, cell.get("t")) for address, cell in
                  module.worksheet_cells(BytesIO(xml.encode()), ns)]
        self.assertEqual(values, [("A1", None), ("A2", None)])

    def test_workbook_triage_includes_hidden_worksheets_and_skips_chart_sheets(self):
        from io import BytesIO
        ns = module.NS[1:-1]
        rel = module.WORKBOOK_RELATIONSHIPS[module.NS]
        data = BytesIO()
        with ZipFile(data, "w") as book:
            book.writestr("xl/workbook.xml", f'<workbook xmlns="{ns}" xmlns:r="{rel}"><sheets>'
                          '<sheet name="Chart" r:id="c"/><sheet name="Clean" r:id="a"/>'
                          '<sheet name="Hidden" state="hidden" r:id="b"/></sheets></workbook>')
            book.writestr("xl/_rels/workbook.xml.rels", f'<Relationships><Relationship Id="a" Type="{rel}/worksheet" Target="a.xml"/>'
                          f'<Relationship Id="b" Type="{rel}/worksheet" Target="b.xml"/>'
                          f'<Relationship Id="c" Type="{rel}/chartsheet" Target="c.xml"/></Relationships>')
            for name, cells in [("a", ""), ("b", '<c t="e"><v>#REF!</v></c>')]:
                book.writestr(f"xl/{name}.xml", f'<worksheet xmlns="{ns}"><sheetData><row>{cells}</row></sheetData></worksheet>')
        self.assertEqual(module.workbook_errors(data), {"worksheetsScanned": 2, "otherSheetsSkipped": 1,
                         "sheetsWithStoredErrors": [{"sheet": "Hidden", "storedErrors": 1}]})

    def test_missing_coordinates_follow_the_previous_row_and_column(self):
        from io import BytesIO
        ns = module.NS
        xml = (f'<worksheet xmlns="{ns[1:-1]}"><sheetData><row><c/><c r="Z1"/><c/></row>'
               '<row r="5"><c r="C5"/><c/></row><row/><row><c/></row></sheetData></worksheet>')
        cells = [address for address, _ in module.worksheet_cells(BytesIO(xml.encode()), ns)]
        self.assertEqual(cells, ["A1", "Z1", "AA1", "C5", "D5", "A7"])

    def test_strict_and_transitional_labels_and_formula_evidence_agree(self):
        profiles = [
            ("http://schemas.openxmlformats.org/spreadsheetml/2006/main",
             "http://schemas.openxmlformats.org/officeDocument/2006/relationships"),
            ("http://purl.oclc.org/ooxml/spreadsheetml/main",
             "http://purl.oclc.org/ooxml/officeDocument/relationships"),
        ]
        results = []
        with tempfile.TemporaryDirectory() as scratch:
            path = Path(scratch) / "labels.xlsx"
            for ns, rel in profiles:
                with ZipFile(path, "w") as book:
                    book.writestr("xl/workbook.xml", f'<workbook xmlns="{ns}" xmlns:r="{rel}"><sheets><sheet name="Q" r:id="s"/></sheets></workbook>')
                    book.writestr("xl/_rels/workbook.xml.rels", f'<Relationships><Relationship Id="s" Target="test.xml" Type="{rel}/worksheet"/><Relationship Id="t" Target="labels.xml" Type="{rel}/sharedStrings"/></Relationships>')
                    book.writestr("xl/labels.xml", f'<sst xmlns="{ns}"><si><r><t>Net </t></r><r><t>sales</t></r></si></sst>')
                    book.writestr("xl/test.xml", f'<worksheet xmlns="{ns}"><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>2+2</f><v>4</v></c></row></sheetData></worksheet>')
                results.append(module.lookup(path, "Q", ["A1", "B1"]))
        self.assertEqual(results[0], results[1])
        self.assertEqual(results[1]["cells"]["A1"]["text"], "Net sales")
        self.assertEqual(results[1]["cells"]["B1"]["formula"], "2+2")

    def test_dependent_cells_return_the_master_with_its_original_address(self):
        ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
        rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
        with tempfile.TemporaryDirectory() as scratch:
            path = Path(scratch) / "test.xlsx"
            with ZipFile(path, "w") as book:
                book.writestr("xl/workbook.xml", f'<workbook xmlns="{ns}" xmlns:r="{rel}"><sheets><sheet name="S" r:id="s"/></sheets></workbook>')
                book.writestr("xl/_rels/workbook.xml.rels", f'<Relationships><Relationship Id="s" Target="worksheets/s.xml" Type="{rel}/worksheet"/></Relationships>')
                book.writestr("xl/worksheets/s.xml", f'<worksheet xmlns="{ns}"><sheetData>'
                              '<row><c r="A1"><f t="array" ref="A1:A3">B1:B3*2</f></c>'
                              '<c r="C1"><f t="shared" si="2" ref="C1:C2">B1+1</f></c></row>'
                              '<row><c r="A2"><v>4</v></c><c r="C2"><f t="shared" si="2"/><v>5</v></c></row>'
                              '</sheetData></worksheet>')
            self.assertEqual(module.formula_roster(path), [["S", "A1"], ["S", "C1"], ["S", "C2"]])
            self.assertEqual(module.formula_cells(path, "S")["addresses"], ["A1", "C1", "C2"])
            cells = module.lookup(path, "S", ["A2", "A3", "C2", "D2"])["cells"]
        self.assertEqual(cells["A2"]["arrayFormulaMasters"], [{"cell": "A1", "ref": "A1:A3", "formula": "B1:B3*2"}])
        self.assertEqual(cells["A3"]["arrayFormulaMasters"], cells["A2"]["arrayFormulaMasters"])
        self.assertFalse(cells["A3"]["present"])
        self.assertIsNone(cells["C2"]["formula"])
        self.assertEqual(cells["C2"]["sharedFormulaMasters"], [{"cell": "C1", "ref": "C1:C2", "formula": "B1+1"}])
        self.assertEqual(cells["D2"], {"present": False})


if __name__ == "__main__":
    unittest.main()
