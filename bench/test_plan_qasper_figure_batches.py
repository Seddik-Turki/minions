import json
import runpy
import unittest
from pathlib import Path


planner = runpy.run_path(str(Path(__file__).with_name("plan-qasper-figure-batches.py")))


class FigurePlannerTests(unittest.TestCase):
    def test_split_deduplicates_within_question_and_preserves_citation_order(self):
        figures = [{"caption": c, "file": c + ".png"} for c in "ABCDE"]
        answers = [{"answer": {"evidence": ["FLOAT SELECTED: " + c for c in group]}}
                   for group in ("CAE", "CDB")]
        question = {"question_id": "q", "question": "Compare the tables.", "answers": answers}
        paper = {"figures_and_tables": figures, "qas": [question]}
        batches = planner["plan"]({"paper-one": paper, "paper-two": paper})
        self.assertEqual([(b["paperId"], b["questionId"], b["images"]) for b in batches], [
            ("paper-one", "q", ["C.png", "A.png", "E.png"]),
            ("paper-one", "q", ["D.png", "B.png"]),
            ("paper-two", "q", ["C.png", "A.png", "E.png"]),
            ("paper-two", "q", ["D.png", "B.png"]),
        ])

        numbered = planner["plan"]({"paper-one": paper, "paper-two": paper}, number_batches=True)
        self.assertEqual([(b.pop("batchNumber"), b.pop("batchCount")) for b in numbered],
                         [(1, 2), (2, 2), (1, 2), (2, 2)])
        self.assertEqual(numbered, batches)

    def test_figure_caption_must_identify_one_entry_in_its_paper(self):
        question = {"question_id": "q7", "question": "Which figure?",
                    "answers": [{"answer": {"evidence": ["FLOAT SELECTED: Table IV"]}}]}
        for files in ([], ["a.png", "b.png"]):
            with self.subTest(files=files):
                paper = {"qas": [question], "figures_and_tables": [
                    {"caption": "Table IV", "file": name} for name in files
                ]}
                message = f"paper1 question q7: figure caption 'Table IV' matches {len(files)} figure entries"
                with self.assertRaisesRegex(ValueError, message):
                    planner["plan"]({"paper1": paper})

    def test_shared_calls_reorder_batches_to_reduce_image_loads(self):
        batches = [
            {"questionId": q, "batchNumber": 1, "question": q, "images": list(images)}
            for q, images in zip(("q1", "q2", "q3", "q4"), ("ab", "bc", "ba", "cb"))
        ]
        calls = list(planner["shared_calls"]("paper", batches, 2))
        self.assertEqual(calls, [
            ["paper", ["a", "b"], [["q1", 1, "q1", [0, 1]], ["q3", 1, "q3", [1, 0]]]],
            ["paper", ["b", "c"], [["q2", 1, "q2", [0, 1]], ["q4", 1, "q4", [1, 0]]]],
        ])

    def test_missing_figure_rebuilds_offsets_and_keeps_deferred_batch_numbers(self):
        figures = [{"caption": c, "file": c} for c in "ABCD"]
        question = {"question_id": "q", "question": "Compare.", "answers": [
            {"answer": {"evidence": ["FLOAT SELECTED: " + c for c in "ABCD"]}}
        ]}
        paper = {"figures_and_tables": figures, "qas": [question]}
        recover = planner["missing_figure_plan"]
        report = recover({"p": paper, "other": paper}, "p", ["C"], 2)
        self.assertEqual([(b["batchNumber"], b["batchCount"], b["images"])
                          for b in report["deferredBatches"]], [(1, 2, ["A", "B", "C"])])
        self.assertEqual(report["readyCalls"], [["p", ["D"], [["q", 2, "Compare.", [0]]]]])
        both = recover({"p": paper}, "p", ["D", "C", "D"], 2)
        self.assertEqual(both["missingImages"], ["C", "D"])
        self.assertEqual(both["readyCalls"], [])
        self.assertEqual(both["firstQuestionRepair"], {"questionId": "q", "images": ["C", "D"]})
        self.assertEqual(both["repairGains"], [
            {"image": "C", "batches": 1, "questions": 0},
            {"image": "D", "batches": 1, "questions": 0},
        ])
        self.assertEqual([b["batchNumber"] for b in both["deferredBatches"]], [1, 2])
        with self.assertRaisesRegex(ValueError, "No figure batch"):
            recover({"p": paper}, "p", ["C", "absent"], 2)

    def test_inline_retry_preserves_second_batch_filenames(self):
        captions = ["a", "b", "c", "d", "e"]
        question = {"question_id": "q", "question": "Compare.", "answers": [
            {"answer": {"evidence": ["FLOAT SELECTED: " + c for c in captions]}}
        ]}
        papers = {"p": {"qas": [question], "figures_and_tables": [
            {"caption": c, "file": c + ".png"} for c in captions
        ]}}
        retry = planner["retry_figure_batch"](papers, "p", "q", 2, inline_image_names=True)
        self.assertEqual(retry, ["p", [["q", 2, "Compare.", ["d.png", "e.png"]]]])

    def test_mixed_evidence_stays_with_its_own_annotation(self):
        question = {"question_id": "q", "question": "Compare the results.", "answers": [
            {"annotation_id": aid, "answer": {"evidence": citations}}
            for aid, citations in [
                ("a", ["FLOAT SELECTED: A", "paragraph one"]),
                ("b", ["paragraph two", "FLOAT SELECTED: B"]),
                ("c", ["FLOAT SELECTED: A"]),
                ("d", ["paragraph three"]),
            ]
        ]}
        papers = {"p": {"qas": [question], "figures_and_tables": [
            {"caption": c, "file": c + ".png"} for c in "AB"
        ]}}
        evidence = []
        self.assertEqual(planner["plan"](papers, evidence), planner["plan"](papers))
        self.assertEqual(evidence, [
            {"paperId": "p", "questionId": "q", "annotationId": "a",
             "images": ["A.png"], "textEvidence": ["paragraph one"]},
            {"paperId": "p", "questionId": "q", "annotationId": "b",
             "images": ["B.png"], "textEvidence": ["paragraph two"]},
        ])

    def test_packet_selection_uses_utf8_bytes_and_keeps_literal_on_ties(self):
        for passage, indexed_wins in [("\u6c34" * 4, True), ("\U0001f642" * 3, True),
                                      ("a" * 11, False)]:
            with self.subTest(passage=passage):
                annotation = {"questionId": "q", "annotationId": "a", "images": ["A.png"],
                              "textEvidence": [passage, passage]}
                row = {"paperId": "p", **annotation}
                literal = {"paperId": "p", "annotations": [annotation]}
                indexed = {"paperId": "p", "texts": [passage],
                           "annotations": [dict(annotation, textEvidence=[0, 0])]}
                plain, packed = [json.dumps(body, ensure_ascii=False, separators=(",", ":"))
                                 for body in (literal, indexed)]
                if indexed_wins:
                    self.assertLess(len(plain), len(packed))
                    self.assertEqual(len(plain.encode()) - len(packed.encode()), 1)
                else:
                    self.assertEqual(len(plain.encode()), len(packed.encode()))
                expected = packed if indexed_wins else plain
                self.assertEqual(list(planner["mixed_packet_lines"]([row])),
                                 [expected.encode("utf-8") + b"\n"])

    def test_capped_packets_split_at_annotations_and_charge_the_final_lf(self):
        rows = [{"paperId": "p", "annotationId": aid, "textEvidence": ["one"]} for aid in "abc"]
        export = planner["mixed_packet_lines"]
        pair, = export(rows[:2])
        single, = export(rows[2:])
        self.assertEqual(list(export(rows, len(pair))), [pair, single])
        self.assertEqual(len(list(export(rows, len(pair) - 1))), 3)
        with self.assertRaisesRegex(ValueError, "p annotation a requires"):
            list(export(rows, len(single) - 1))

    def test_minimize_bytes_keeps_shared_passage_in_one_packet(self):
        export = planner["mixed_packet_lines"]
        rows = [{"paperId": "p", "annotationId": aid, "images": [], "textEvidence": [text]}
                for aid, text in zip("abc", ["short", "x" * 100, "x" * 100])]
        first_two, = export(rows[:2])
        last_two, = export(rows[1:])
        cap = max(len(first_two), len(last_two))
        greedy = list(export(rows, cap))
        optimized = list(export(rows, cap, minimize_bytes=True))
        self.assertEqual(len(greedy), 2)
        self.assertEqual(optimized, [next(export(rows[:1])), last_two])
        self.assertLess(sum(map(len, optimized)), sum(map(len, greedy)))

    def test_byte_tie_keeps_reused_image_with_one_worker(self):
        export = planner["mixed_packet_lines"]
        rows = [{"paperId": "p", "annotationId": str(i), "textEvidence": ["abc"], "images": [img]}
                for i, img in enumerate(["A", "A", "B"])]
        pair, = export(rows[:2])
        single, = export(rows[2:])
        self.assertEqual(list(export(rows, len(pair), minimize_bytes=True)), [pair, single])

    def test_balancing_changes_ownership_and_keeps_both_batches_of_one_paper_together(self):
        roster = [("A", ["a"]), ("A", ["b"]), ("B", ["a", "b", "c"]),
                  ("C", ["a", "b"]), ("D", ["a"])]
        for by_images, owners in [(False, [1, 1, 2, 2, 1]), (True, [2, 2, 1, 2, 1])]:
            with self.subTest(by_images=by_images):
                batches = [{"paperId": paper, "images": images} for paper, images in roster]
                planner["assign_workers"](batches, 2, balance_images=by_images)
                self.assertEqual([b["worker"] for b in batches], owners)
                self.assertEqual([(b["paperId"], b["images"]) for b in batches], roster)


if __name__ == "__main__":
    unittest.main()
