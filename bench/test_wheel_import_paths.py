"""Exercise source import lookups through the single-wheel CLI."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


class WheelImportPathTest(unittest.TestCase):
    def test_each_candidate_must_have_one_source_body(self):
        module = "demo/item.py"
        package = "demo/item/__init__.py"
        script = Path(__file__).with_name("survey-pip-vendoring.py")
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "build.whl"
            for repeated in (None, module, package):
                with self.subTest(repeated=repeated):
                    with ZipFile(wheel, "w") as archive:
                        archive.writestr(module, "class Original: pass")
                        archive.writestr(package, "raise RuntimeError('must never execute')")
                        if repeated:
                            with self.assertWarns(UserWarning):
                                archive.writestr(repeated, "class Replacement: pass")
                    result = subprocess.run(
                        [sys.executable, script, wheel, "--compare-import-paths"],
                        capture_output=True, text=True)
                    if repeated:
                        self.assertEqual(result.returncode, 2)
                        self.assertEqual(result.stdout, "")
                        self.assertIn("duplicate wheel member " + repeated, result.stderr)
                    else:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        row, = json.loads(result.stdout)
                        pair, = row["collisions"]
                        self.assertEqual(pair["archiveSelected"], package)
                        self.assertEqual(pair["selected"], package)
                        self.assertEqual(pair["topLevelClasses"], {module: ["Original"], package: []})
