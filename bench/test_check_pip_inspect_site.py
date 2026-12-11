import codecs
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


class InspectCoverageTest(unittest.TestCase):
    def test_ambiguous_saved_reports(self):
        with TemporaryDirectory() as tmp:
            site = Path(tmp)
            report = site / "report.json"
            command = [sys.executable, str(Path(__file__).with_name("check-pip-inspect-site.py")), tmp, str(report)]
            for body, field in [
                (r'{"installed":[{}],"inst\u0061lled":[]}', "installed"),
                ('{"installed":[{"metadata":{"version":"2","version":"1"}}]}', "version"),
            ]:
                with self.subTest(field=field):
                    report.write_text(body, encoding="utf-8")
                    result = subprocess.run(command, capture_output=True)
                    self.assertEqual((result.returncode, result.stdout), (1, b""))
                    self.assertEqual(result.stderr.decode().strip(), f"Repeated report field: {field}")

    def test_saved_report_encodings(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / "demo.dist-info"
            folder.mkdir()
            (folder / "METADATA").write_text("Name: Caf\u00e9\nVersion: 1\n", encoding="utf-8")
            row = {"metadata_location": str(folder), "metadata": {"name": "Caf\u00e9", "version": "1"}}
            body = json.dumps({"installed": [row]}, ensure_ascii=False)
            report = root / "report.json"
            cmd = [sys.executable, str(Path(__file__).with_name("check-pip-inspect-site.py")), str(root), str(report)]
            outputs = []
            for encoding, bom in (("utf-8", b""), ("utf-8", codecs.BOM_UTF8),
                                  ("utf-16-le", codecs.BOM_UTF16_LE), ("utf-16-be", codecs.BOM_UTF16_BE)):
                report.write_bytes(bom + body.encode(encoding))
                outputs.append(subprocess.check_output(cmd))
            self.assertEqual(len(set(outputs)), 1)
            self.assertEqual(json.loads(outputs[0])["reportedRecords"], 1)
            report.write_bytes(codecs.BOM_UTF16_LE + body.encode("utf-16-le")[:-1])
            failed = subprocess.run(cmd, capture_output=True)
            self.assertEqual((failed.returncode, failed.stdout), (1, b""))
            self.assertNotIn(b"Traceback", failed.stderr)

    def test_location_identity_and_exit_status(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            site = root / "site"
            dirs = [site / f"demo-{v}.dist-info" for v in ("1", "2")]
            for v, folder in enumerate(dirs, 1):
                folder.mkdir(parents=True)
                (folder / "METADATA").write_text(f"Name: Demo\nVersion: {v}\n", encoding="utf-8")

            def row(path, version):
                return {"metadata_location": str(path), "metadata": {"name": "Demo", "version": version}}

            def check(rows, status, *options):
                report = root / "report.json"
                report.write_text(json.dumps({"installed": rows}), encoding="utf-8")
                cmd = [sys.executable, str(Path(__file__).with_name("check-pip-inspect-site.py")), str(site), str(report), *options]
                result = subprocess.run(cmd, capture_output=True)
                self.assertEqual(result.returncode, status, result.stderr)
                if status == 1:
                    self.assertEqual(result.stdout, b"")
                    self.assertNotIn(b"Traceback", result.stderr)
                    return
                return json.loads(result.stdout)

            rows = [row(dirs[0], "1"), row(dirs[1], "2")]
            self.assertEqual(check(rows[::-1] + [row(root / "other.dist-info", "1")], 0)["outOfScopeRows"], 1)
            result = check([row(dirs[0], "0"), row(site / "extra.dist-info", "3")], 3)
            self.assertEqual(result["missing"], [{"directory": dirs[1].name, "name": "Demo", "version": "2"}])
            self.assertEqual(result["changed"][0]["reported"]["version"], "0")
            self.assertEqual(result["extra"][0]["directory"], "extra.dist-info")
            (dirs[0] / "METADATA").write_text("Name: Demo\nVersion: 1\nRequires-Dist: a\nRequires-Dist: a\n"
                                             "Requires-Dist: b;\n python_version >= '3'\n", encoding="utf-8")
            check(rows, 0)
            changed = check(rows, 3, "--requires-dist")["changed"]
            self.assertEqual(changed[0]["physical"]["requires_dist"], ["a", "a", "b; python_version >= '3'"])
            rows[0]["metadata"]["requires_dist"] = ["   b;\npython_version >= '3'", "a", "a"]
            check(rows, 0, "--requires-dist")
            rows[0]["metadata"]["requires_dist"].pop()
            check(rows, 3, "--requires-dist")
            rows[0]["metadata"]["requires_dist"] = "a"
            check(rows, 1, "--requires-dist")
            del rows[0]["metadata"]["requires_dist"]
            check(rows + rows, 1)
            check([row("relative.dist-info", "1")], 1)
            relative = [row(Path("site") / d.name, str(i)) for i, d in enumerate(dirs, 1)]
            self.assertEqual(check(relative, 0, "--report-base", str(root)), check(rows, 0))
            check(relative + [rows[0]], 1, "--report-base", str(root))
            check(relative, 1, "--report-base", ".")
            check(relative, 1, "--report-base", str(root / "absent"))
            (dirs[0] / "METADATA").write_bytes("Name: Caf\u00e9\r\nVersion: 1 \r\n".encode("utf-8"))
            rows[0]["metadata"] = {"name": "Caf\u00e9", "version": "1 "}
            check(rows, 0)
            if sys.platform == "win32":
                upper = site / "UPPER-3.DIST-INFO"
                upper.mkdir()
                (upper / "METADATA").write_text("Name: Demo\nVersion: 3\n", encoding="utf-8")
                check(rows + [row(upper, "3")], 0)
                check(rows + [row(upper, "3"), row(site / upper.name.lower(), "3")], 1)
            (dirs[0] / "METADATA").write_bytes(b"Name: bad\xff\nVersion: 1\n")
            check(rows, 1)
            (dirs[0] / "METADATA").write_text("Name: Demo\nVersion: 1\n", encoding="utf-8")
            (dirs[1] / "METADATA").unlink()
            check(rows, 1)
