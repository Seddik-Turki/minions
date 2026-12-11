from pathlib import Path
import runpy
import unittest

plan = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))["plan"]


class SharedImageTests(unittest.TestCase):
    def test_shared_and_split(self):
        rows = [["A", "one", ["b", "b"]], ["A", "two", ["a", "b", "c"]], ["B", "one", ["b"]]]
        self.assertEqual(plan(rows, 2), [
            {"paper": "A", "images": ["a", "b"], "questions": [["one", [1]], ["two", [0, 1]]]},
            {"paper": "A", "images": ["c"], "questions": [["two", [0]]]},
            {"paper": "B", "images": ["b"], "questions": [["one", [0]]]},
        ])

    def test_bad_or_empty_roster(self):
        self.assertEqual(plan([], 3), [])
        row = ["A", "q", ["x"]]
        for rows, limit in [([row, row], 3), ([["A", "q", []]], 3), ([row], 0), ({}, 1)]:
            with self.assertRaises(ValueError):
                plan(rows, limit)
