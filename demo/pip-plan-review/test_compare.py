import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

from compare import selections, compare


class PipPlansTest(unittest.TestCase):
    def test_real_offline_resolution(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            wheels = {}
            for name, version, requires in [("example_leaf", "1", ""), ("example_leaf", "2", ""),
                                            ("example_app", "1", "Requires-Dist: example-leaf>=1\n")]:
                dist = f"{name}-{version}.dist-info"
                wheel = root / f"{name}-{version}-py3-none-any.whl"
                with zipfile.ZipFile(wheel, "w") as archive:
                    archive.writestr(f"{dist}/METADATA",
                                     f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n{requires}")
                    archive.writestr(f"{dist}/WHEEL", "Wheel-Version: 1.0\nGenerator: fixture\n"
                                     "Root-Is-Purelib: true\nTag: py3-none-any\n")
                    archive.writestr(f"{dist}/RECORD", "")
                wheels[name, version] = wheel

            plans = []
            for index, args in enumerate([["example-app"], ["example-app", str(wheels["example_leaf", "1"])] ]):
                report = root / f"plan-{index}.json"
                subprocess.run([sys.executable, "-m", "pip", "--isolated", "--disable-pip-version-check",
                                "install", "--dry-run", "--ignore-installed", "--no-index", "--no-cache-dir",
                                "--find-links", str(root), "--report", str(report), *args],
                               check=True, capture_output=True)
                plans.append(selections(report))
            changes = compare(*plans)
            self.assertEqual(len(changes), 1)
            leaf, = changes
            self.assertEqual(leaf["name"], "example-leaf")
            self.assertEqual(leaf["before"], dict(version="2", requested=False, directURL=False,
                                                  yanked=False, requestedExtras=[]))
            self.assertEqual(leaf["after"], dict(version="1", requested=True, directURL=True,
                                                 yanked=False, requestedExtras=[]))
            self.assertNotIn(str(root), json.dumps(changes))
            self.assertEqual(compare(plans[0], plans[0]), [])


if __name__ == "__main__":
    unittest.main()
