"""Check ranking and certification when a monthly shortlist omits a tied tail."""
from pathlib import Path
import runpy
import unittest


audit = runpy.run_path(str(Path(__file__).with_name("survey-flight-lookup-shortlists.py")))["audit"]


class ShortlistCutoffTest(unittest.TestCase):
    def test_named_candidate_at_cutoff_wins_identifier_tie(self):
        for sign in (1, -1):
            for batch_size in (1, 2):
                with self.subTest(sign=sign, batch_size=batch_size):
                    months = [{"B": 10, "A": sign * 4}, {"A": sign * 6}]
                    report = audit(months, depth=1, target=1, batch_size=batch_size)
                    self.assertEqual(report["candidateTop"], ["A"])
                    self.assertEqual(report["cutoff"], 10)
                    self.assertEqual(report["recounted"], 2)
                    self.assertEqual(report["recountRounds"], 2)
                    self.assertTrue(report["certified"])

    def test_unseen_candidate_at_cutoff_prevents_certification(self):
        months = [{"B": 6, "A": 5}, {"C": 6, "A": 1}]
        report = audit(months, depth=1, target=1)
        self.assertEqual(report["candidateTop"], ["B"])
        self.assertEqual(report["cutoff"], report["unseenBound"])
        self.assertFalse(report["certified"])
