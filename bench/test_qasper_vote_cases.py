import runpy
import unittest
from pathlib import Path

survey = runpy.run_path(str(Path(__file__).with_name("survey-qasper.py")))
votes = survey["abstention_votes"]


class QuoteScopeTest(unittest.TestCase):
    def test_overlapping_quotes_and_repeated_occurrences(self):
        def paper(*paragraphs):
            return {"full_text": [{"paragraphs": paragraphs}]}

        papers = {"a": paper("one two one two"), "b": paper("one", "three")}
        matches = {"one": [("a", "S1P1"), ("b", "S1P1")], "one two": [("a", "S1P1")]}
        report = survey["archive_quote_scope"](papers, matches)
        self.assertEqual(report["uniqueInArchive"], 1)
        self.assertEqual(report["lostAfterRemovingPaperId"], [
            {"paper": pid, "position": "S1P1", "quote": "one",
             "paragraphMatches": 2, "matchesAtSamePosition": 2} for pid in papers])


class VoteCasesTest(unittest.TestCase):
    def test_every_question_is_returned_with_its_paper_in_exactly_one_queue(self):
        cases = {"unreviewed": [], "tied": [True, False], "sole": [False],
                 "can-tie": [False, True, True], "stable": [True, True]}
        papers = {}
        for state, labels in cases.items():
            answers = [{"answer": {"unanswerable": label, "evidence": ["e"] if label else []}}
                       for label in labels]
            papers[state] = {"qas": [{"question_id": "shared-id", "answers": answers}]}

        self.assertEqual(votes(papers)["singleRemovalStates"], dict.fromkeys(cases, 1))
        for state in cases:
            with self.subTest(state=state):
                self.assertEqual(votes(papers, state), {"state": state, "count": 1, "items": [
                    {"paperId": state, "questionId": "shared-id"}]})
        self.assertEqual(votes({"sole": papers["sole"]}, "stable")["items"], [])

    def test_reuse_compares_complete_alternative_answers_across_papers(self):
        def question(*annotations):
            answers = [{"answer": {"unanswerable": False, "yes_no": None,
                                   "free_form_answer": "", "extractive_spans": spans}}
                       for spans in annotations]
            return {"question": "Which?", "answers": answers}

        papers = {"a": {"qas": [question(["B", " A "], ["C"]), question(["A", "A", "B"])]},
                  "b": {"qas": [question(["A", "B"]), question(["C"], []), question()]}}
        self.assertEqual(survey["extractive_reuse"](papers), {
            "wordings": 1, "pairs": 2, "sharedReference": 1, "disjointReferences": 1})

    def test_packet_lookup_requires_one_record_for_the_question_id(self):
        question = {"question_id": "q", "question": "Which?"}
        paper = {"qas": [question], "full_text": [{"paragraphs": ["Evidence"]}]}
        lookup = survey["measure"]
        self.assertEqual(lookup({"a": paper}, question_id="q")["paper"], "a")
        self.assertIsNone(lookup({"a": paper}, question_id="missing"))
        for papers in ({"a": paper, "b": paper}, {"a": {**paper, "qas": [question, question]}}):
            with self.assertRaisesRegex(ValueError, "ambiguous Qasper question ID"):
                lookup(papers, question_id="q")
