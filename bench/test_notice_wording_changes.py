"""Check release comparisons when matching notice counts stay constant."""
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile


class NoticeWordingTest(unittest.TestCase):
    def test_stable_count_can_hide_four_distinct_changes(self):
        compare = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))["notice_wording_changes"]
        before = {"gone": "source text", "kept-a": "source text", "kept-b": "other"}
        after = {"new": "source text", "kept-a": "other", "kept-b": "source\ntext"}
        with TemporaryDirectory() as directory:
            wheels = []
            for version, prefix, files in [("1", "", before), ("2", "licenses/", after)]:
                wheel = Path(directory) / f"pip-{version}-py3-none-any.whl"
                root = f"pip-{version}.dist-info/"
                with ZipFile(wheel, "w") as archive:
                    archive.writestr(root + "METADATA", "Metadata-Version: 2.4\n" +
                                     "".join(f"License-File: {name}\n" for name in files) + "\n")
                    for name, payload in files.items():
                        archive.writestr(root + prefix + name, payload)
                wheels.append(wheel)
            baseline, change = compare(wheels, "source text")
        self.assertEqual(baseline, {"release": "1", "inventory": 3, "matching": 2})
        self.assertEqual(change, {"release": "2", "inventory": 3, "matching": 2,
                                  "addedMatchingPaths": ["new"], "removedMatchingPaths": ["gone"],
                                  "gainedWording": ["kept-b"], "lostWording": ["kept-a"]})
