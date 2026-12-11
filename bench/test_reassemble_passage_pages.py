import hashlib
import json
import subprocess
import sys
import tempfile
import runpy
import unittest
from pathlib import Path

assemble = runpy.run_path(str(Path(__file__).with_name("reassemble-passage-pages.py")))["reassemble"]


class PassagePagesTest(unittest.TestCase):
    text = "a😀bcdef"
    key = "p/S1P1"

    def page(self, start, end):
        return {"id": self.key, "length": len(self.text), "start": start, "end": end,
                "text": self.text[start:end]}

    def test_reordered_overlaps_and_duplicates(self):
        tail = self.page(2, 7)
        pages = [tail, self.page(0, 3), tail, self.page(1, 2)]
        digest = hashlib.sha256(self.text.encode()).hexdigest()
        self.assertEqual(assemble(self.key, 7, pages, digest.upper()), {"id": self.key, "text": self.text})
        with self.assertRaisesRegex(ValueError, "SHA-256 differs"):
            assemble(self.key, 7, pages, "0" * 64)

    def test_gaps_and_conflicts_inside_partial_result(self):
        pages = [self.page(1, 3), self.page(4, 6)]
        self.assertEqual(assemble(self.key, 7, pages)["missingRanges"], [[0, 1], [3, 4], [6, 7]])
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            assemble(self.key, 7, pages + [dict(self.page(5, 7), text="XX")])

    def test_expected_shape(self):
        for changes in ({"id": "other"}, {"start": False}, {"end": 1.0}, {"length": 8}, {"text": ""}):
            with self.assertRaises(ValueError):
                assemble(self.key, 7, [dict(self.page(0, 1), **changes)])
        self.assertEqual(assemble(self.key, 0, []), {"id": self.key, "text": ""})

    def test_repeated_fields_cannot_redirect_a_page(self):
        script = Path(__file__).with_name("reassemble-passage-pages.py")
        with tempfile.TemporaryDirectory() as folder:
            pages = Path(folder) / "pages.jsonl"
            manifest = Path(folder) / "manifest.json"
            page = json.dumps(self.page(0, 7))
            row = json.dumps({"id": self.key, "length": 7, "textSha256": hashlib.sha256(self.text.encode()).hexdigest()})
            for page_body, identity, args in (
                ('{"id":"other/S1P1",' + page[1:], row, [self.key, "7"]),
                (page, '{"id":"other/S1P1",' + row[1:], ["--manifest", str(manifest)]),
                ('{"text":"XXXXXXX",' + page[1:], row, ["--manifest", str(manifest), "--missing-only"]),
            ):
                pages.write_text(page_body + "\n", encoding="utf-8")
                manifest.write_text("[" + identity + "]", encoding="utf-8")
                result = subprocess.run([sys.executable, str(script), *args, str(pages)], capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (1, b""))
                self.assertIn(b"Repeated JSON field", result.stderr)

    def test_manifest_cli(self):
        script = Path(__file__).with_name("reassemble-passage-pages.py")
        row = {"id": self.key, "length": 7, "textSha256": hashlib.sha256(self.text.encode()).hexdigest()}
        other = dict(row, id="p/S2P1")
        with tempfile.TemporaryDirectory() as folder:
            manifest = Path(folder) / "manifest.json"
            pages = Path(folder) / "pages.jsonl"
            manifest.write_text(json.dumps([row, other, row]), encoding="utf-8")
            cmd = [sys.executable, str(script), "--manifest", str(manifest), str(pages)]
            def run(delivery):
                pages.write_text("".join(json.dumps(p) + "\n" for p in delivery), encoding="utf-8")
                return subprocess.run(cmd, capture_output=True)
            page = self.page(0, 7)
            partial = run([page])
            self.assertEqual(partial.returncode, 3)
            self.assertEqual(json.loads(partial.stdout)[1], {"id": other["id"], "missingRanges": [[0, 7]]})
            complete = run([dict(page, id=other["id"]), page, page])
            self.assertEqual(complete.returncode, 0)
            self.assertEqual(json.loads(complete.stdout), [
                {"id": r["id"], "text": self.text} for r in (row, other, row)])
            for bad in (dict(page, id="unassigned"), dict(page, text="1234567")):
                result = run([bad])
                self.assertEqual((result.returncode, result.stdout), (1, b""))
            cmd.extend(["--next-requests", "256"])
            plan = run([self.page(2, 4), dict(page, id=other["id"])])
            self.assertEqual((plan.returncode, json.loads(plan.stdout)),
                             (3, [[self.key, 0, 256, 2], [self.key, 4, 256]]))
            cmd[-1] = "5"
            impossible = run([])
            self.assertEqual((impossible.returncode, impossible.stdout), (1, b""))
            del cmd[-2:]
            cmd.append("--missing-only")
            missing = run([dict(page, id=other["id"])])
            self.assertEqual(missing.returncode, 3)
            self.assertEqual(json.loads(missing.stdout), [{"id": self.key, "missingRanges": [[0, 7]]}])
            done = run([page, dict(page, id=other["id"])])
            self.assertEqual((done.returncode, json.loads(done.stdout)), (0, []))
            wrong = run([dict(page, text="1234567")])
            self.assertEqual((wrong.returncode, wrong.stdout), (1, b""))
            manifest.write_text(json.dumps([row, dict(row, length=6)]), encoding="utf-8")
            result = run([])
            self.assertEqual((result.returncode, result.stdout), (1, b""))
