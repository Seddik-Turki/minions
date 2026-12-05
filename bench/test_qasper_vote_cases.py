import runpy
import unittest
from pathlib import Path

survey = runpy.run_path(str(Path(__file__).with_name("survey-qasper.py")))
votes = survey["abstention_votes"]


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
