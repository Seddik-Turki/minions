import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class PredictionComparisonTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.manifest = root / "manifest.csv"
        self.first = root / "first.csv"
        self.second = root / "second.csv"
        self.manifest.write_text("id,group,truth\nz,P,a\nx,P,a\ny,P,a\nw,P,a\nv,Q,b\n")
        self.first.write_text("id,prediction\nv,b\nw,a\ny,b\nx,a\nz,b\n")
        self.second.write_text("id,prediction\nx,b\ny,a\nz,c\nv,b\nw,a\n")

    def cli(self, *args):
        script = Path(__file__).with_name("compare-prediction-runs.py")
        return subprocess.run([sys.executable, script, self.manifest, self.first, self.second, *args],
                              capture_output=True, text=True)

    def test_label_and_correctness_changes_differ_on_wrong_to_wrong(self):
        labels = self.cli("--label-changes-for", "P")
        self.assertEqual(labels.returncode, 0, labels.stderr)
        self.assertEqual(json.loads(labels.stdout), {
            "group": "P", "examples": 4, "labelChanges": [
                {"id": "z", "truth": "a", "first": "b", "second": "c"},
                {"id": "x", "truth": "a", "first": "a", "second": "b"},
                {"id": "y", "truth": "a", "first": "b", "second": "a"}]})
        correctness = self.cli("--changed-ids-for", "P")
        self.assertEqual(correctness.returncode, 0, correctness.stderr)
        self.assertEqual(json.loads(correctness.stdout), {
            "group": "P", "counts": {"both": 1, "firstOnly": 1, "secondOnly": 1, "neither": 1},
            "changedIds": {"firstOnly": ["x"], "secondOnly": ["y"]}})
        other = self.cli("--label-changes-for", "Q")
        self.assertEqual(other.returncode, 0, other.stderr)
        self.assertEqual(json.loads(other.stdout), {"group": "Q", "examples": 1, "labelChanges": []})

    def test_filtered_reports_validate_ids_outside_group(self):
        original = self.second.read_text()
        for invalid, message in [(original.replace("v,b\n", ""), "missing IDs"),
                                 (original + "extra,a\n", "unexpected IDs"),
                                 (original + "v,b\n", "duplicate ID")]:
            self.second.write_text(invalid)
            for option in ("--label-changes-for", "--changed-ids-for"):
                with self.subTest(option=option, error=message):
                    result = self.cli(option, "P")
                    self.assertEqual(result.returncode, 1)
                    self.assertEqual(result.stdout, "")
                    self.assertIn(message, result.stderr)
