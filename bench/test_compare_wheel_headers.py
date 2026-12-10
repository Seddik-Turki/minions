import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


class MetadataDeltaTest(unittest.TestCase):
    def test_repeated_folded_and_absent_headers(self):
        with tempfile.TemporaryDirectory() as tmp:
            previous, target = (Path(tmp) / n for n in ("previous.whl", "target.whl"))
            for path, fields in [(previous, "Tag: A\nTag: A\nTag: B\nGone: yes"),
                                 (target, "tag: B\nTag: A\nNew: some\n value")]:
                with ZipFile(path, "w") as z:
                    z.writestr("demo.dist-info/METADATA", fields + "\n\nTag: body\n")
            cmd = [sys.executable, str(Path(__file__).with_name("compare-wheel-headers.py")), str(previous), str(target)]
            result = json.loads(subprocess.check_output(cmd))
            self.assertEqual(result, {"tag": {"removed": ["A"], "added": []},
                                      "gone": {"removed": ["yes"], "added": []},
                                      "new": {"removed": [], "added": ["some value"]}})
            self.assertEqual(json.loads(subprocess.check_output(cmd + ["--field", "TAG"])), {"tag": result["tag"]})
            with ZipFile(target, "a") as z:
                z.writestr("other.dist-info/METADATA", "Name: other\n")
            bad = subprocess.run(cmd, capture_output=True)
            self.assertEqual((bad.returncode, bad.stdout), (1, b""))
            self.assertIn(b"found 2", bad.stderr)

    def test_declared_files_resolve_exact_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = []
            for version in (1, 2):
                wheel = Path(tmp) / f"{version}.whl"
                paths.append(wheel)
                root = f"demo-{version}.dist-info/"
                with ZipFile(wheel, "w") as z:
                    z.writestr(root + "METADATA", "License-File: a/LICENSE\nLicense-File: b/LICENSE\n\n")
                    z.writestr(root + "licenses/a/LICENSE", str(version))
                    z.writestr(root + "b/LICENSE", "stable")
            cmd = [sys.executable, str(Path(__file__).with_name("compare-wheel-headers.py")),
                   *map(str, paths), "--license-files"]
            result = json.loads(subprocess.check_output(cmd))
            self.assertEqual(list(result), ["a/LICENSE"])
            self.assertEqual(result["a/LICENSE"]["target"]["member"], root + "licenses/a/LICENSE")
            with ZipFile(paths[1], "a") as z:
                z.writestr(root + "a/LICENSE", "also present")
            bad = subprocess.run(cmd, capture_output=True)
            self.assertEqual((bad.returncode, bad.stdout), (1, b""))
            self.assertIn(b"exactly one archive member", bad.stderr)

    def test_description_is_excluded_but_its_crc_is_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "demo.whl"
            cmd = [sys.executable, str(Path(__file__).with_name("compare-wheel-headers.py")),
                   str(wheel), str(wheel)]
            for newline in (b"\n", b"\r\n", b"\r"):
                data = newline.join([b"Name: demo", b"Tag: folded", b" value", b"", b"x"*200000])
                with ZipFile(wheel, "w") as archive:
                    archive.writestr("demo.dist-info/METADATA", data)
                self.assertEqual(json.loads(subprocess.check_output(cmd)), {})
                raw = wheel.read_bytes()
                self.assertEqual(raw.count(data), 1)
                wheel.write_bytes(raw.replace(data, data[:-1] + b"y"))
                bad = subprocess.run(cmd, capture_output=True)
                self.assertEqual((bad.returncode, bad.stdout), (1, b""))
                self.assertIn(b"CRC", bad.stderr)
