import io
import hashlib
import json
import os
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import Mock, patch
from pathlib import Path

survey = runpy.run_path(str(Path(__file__).with_name("survey-qasper.py")))
votes = survey["abstention_votes"]


class RankedHandoffTest(unittest.TestCase):
    def test_corroborated_packet_selects_encoding_and_skips_ineligible_questions(self):
        export = survey["corroborated_review_packet"]
        text = "evidence " * 25
        question = {"question_id": "q", "question": "Which?", "answers": [
            {"answer": {"evidence": [text]}}, {"answer": {"evidence": [text, "FLOAT SELECTED: Figure 1"]}}]}
        paper = {"full_text": [{"paragraphs": [text, text]}], "qas": [question]}
        self.assertEqual(json.loads(export("p", paper)), ["p", [["q", "Which?", [[1, 1, text]]]]])
        paper["qas"].extend([dict(question, question_id="r"), dict(question, answers=[])])
        self.assertEqual(json.loads(export("p", paper)),
                         ["p", [[1, 1, text]], [["q", "Which?", [0]], ["r", "Which?", [0]]]])
        paper["qas"].clear()
        self.assertEqual(export("p", paper), b'["p",[]]\n')

    def test_token_plan_enforces_secondary_byte_limit(self):
        rows = [["a", "α", []], ["b", "β", []]]
        encode = survey["encode_review_rows"]
        plan = survey["plan_review_splits"]
        size = len(encode("p", rows[:1]))
        with patch.dict(plan.__globals__, payload_token_counts=lambda bodies: [2, 3, 2]):
            self.assertEqual(plan("p", rows, 3, tokens=True, byte_limit=size),
                             [{"questionIds": [key], "tokens": 2, "bytes": size} for key in ("a", "b")])
            with self.assertRaisesRegex(ValueError, "bytes"):
                plan("p", rows, 3, tokens=True, byte_limit=size-1)

    def test_token_plan_allows_a_group_after_an_oversized_prefix(self):
        plan = survey["plan_review_splits"]
        rows = [["a", "?", []], ["b", "?", []]]
        # Token boundaries can change when the selected serialization changes.
        with patch.dict(plan.__globals__, payload_token_counts=lambda bodies: [6, 5, 4]):
            self.assertEqual(plan("p", rows, 5, tokens=True), [{"questionIds": ["a", "b"], "tokens": 5}])
            with self.assertRaisesRegex(ValueError, "No complete split"):
                plan("p", rows, 4, tokens=True)

    def test_plan_review_splits_keeps_shared_passages_together(self):
        plan = survey["plan_review_splits"]
        encode = survey["encode_review_rows"]
        a = [1, 1, "a" * 100]
        b = [1, 2, "b" * 100]
        rows = [["1", "?", [a]], ["2", "?", [b]], ["3", "?", [b]]]
        cap = len(encode("p", rows[:2]))
        expected = [{"questionIds": ["1"], "bytes": len(encode("p", rows[:1]))},
                    {"questionIds": ["2", "3"], "bytes": len(encode("p", rows[1:]))}]
        self.assertEqual(plan("p", rows, cap), expected)
        pinned = plan("p", rows, cap, include_digest=True)
        self.assertEqual([g["packetSha256"] for g in pinned],
                         [hashlib.sha256(encode("p", group)).hexdigest() for group in (rows[:1], rows[1:])])
        self.assertEqual(plan("p", [], cap), [])
        def question_digests(items, limit):
            return {q: digest for g in plan("p", items, limit, include_question_digests=True)
                    for q, digest in g["questionSha256"].items()}
        singles = {row[0]: hashlib.sha256(encode("p", [row])).hexdigest() for row in rows}
        self.assertEqual(question_digests(rows, cap), singles)
        self.assertEqual(question_digests(rows, 10000), singles)
        changed = question_digests([rows[0], ["2", "?", [a]], rows[2]], 10000)
        self.assertEqual([q for q in singles if changed[q] != singles[q]], ["2"])
        with self.assertRaisesRegex(ValueError, "Question 1 requires"):
            plan("p", rows, expected[0]["bytes"] - 1)

    def test_question_retry_preserves_original_evidence_choice(self):
        export = survey["corroborated_review_packet"]
        long = "shared passage " * 30
        def answer(text):
            return {"answer": {"evidence": [text]}}
        def question(key, options):
            return {"question_id": key, "question": key, "answers": [answer(t) for t in options]}
        paper = {"full_text": [{"paragraphs": [long, "short"]}],
                 "qas": [question("a", [long, long]), question("b", ["short", long]),
                         question("c", ["short"])]}
        self.assertEqual(json.loads(export("p", paper, ["b", "b"])),
                         ["p", [["b", "b", [[1, 1, long]]]]])
        self.assertEqual(export("p", paper, ["b", "a"]), export("p", paper))
        for key in ["c", "foreign"]:
            with self.assertRaisesRegex(ValueError, "not assigned"):
                export("p", paper, ["a", key])

    def test_ranked_packet_caps_and_coordinates(self):
        packet = survey["ranked_passage_packet"]
        rows = {"p": {"full_text": [{"paragraphs": ["", "unrelated", "é cat", "cat "*80]}],
                      "qas": [{"question_id": "q", "question": "cat"}]}}
        line = '[1,3,"é cat"]\n'.encode("utf8")
        self.assertEqual(packet(rows, "q", len(line)), line)
        self.assertEqual(packet(rows, "q", len(line)-1), b"")
        self.assertEqual(packet(rows, "q", 64), line + b'[1,2,"unrelated"]\n')
        with self.assertRaisesRegex(ValueError, "Unknown"):
            packet(rows, "missing", 64)

    def test_ranked_packet_method_can_change_first_passage(self):
        packet = survey["ranked_passage_packet"]
        papers = {"p":{"full_text":[{"paragraphs":["cat and dogs", "cat cat", "owl"]}],
                       "qas":[{"question_id":"q","question":"cat"}]}}
        self.assertEqual(packet(papers, "q", 21), b'[1,1,"cat and dogs"]\n')
        self.assertEqual(packet(papers, "q", 21, method="bm25"), b'[1,2,"cat cat"]\n')

    def test_followup_checks_source_text_and_skips_exact_coordinates(self):
        packet = survey["ranked_passage_packet"]
        papers = {"p": {"full_text": [{"paragraphs": ["cat", "cat", "dog"]}],
                        "qas": [{"question_id":"q", "question":"cat"}]}}
        with tempfile.TemporaryDirectory() as directory:
            p, q = (Path(directory)/name for name in ("first", "second"))
            p.write_bytes(packet(papers, "q", 12))
            self.assertEqual(p.read_bytes(), b'[1,1,"cat"]\n')
            q.write_bytes(packet(papers, "q", 12, [p, p]))
            self.assertEqual(q.read_bytes(), b'[1,2,"cat"]\n')
            self.assertEqual(packet(papers, "q", 12, [q, p]), b'[1,3,"dog"]\n')
            for bad in ('[true,1,"cat"]', '[1,1,"dog"]', '[1,9,null]', '[1,'):
                p.write_text(bad, encoding="utf8")
                with self.assertRaises(ValueError):
                    packet(papers, "q", 12, [p])

    def test_title_and_passage_openings_must_agree_at_one_location(self):
        lookup = survey["locate_title_opening"]
        papers = {"a": {"title": "Shared Title A", "full_text": [{"paragraphs": ["Other", "Target text"]}]},
                  "b": {"title": "Shared Title B", "full_text": [{"paragraphs": ["Target  text"]}]}}
        def ids(title, quote):
            rows = lookup(papers, title, "S1P1", passage_opening=quote)["matches"]
            return [row["passageId"] for row in rows]
        self.assertEqual(ids("shared title", None), ["a/S1P1", "b/S1P1"])
        self.assertEqual(ids("SHARED", "Target text"), ["b/S1P1"])
        self.assertEqual(ids("shared title a", "Target"), [])
        self.assertEqual(ids("shared title b", "target"), [])
        self.assertEqual(ids("shared title b", "Tar"), [])
        for ending, quote, expected in [("TITLE  B", "Target", ["b/S1P1"]), ("A", "Target", []),
                                        ("tle B", "Target", []), ("Title", None, [])]:
            rows = lookup(papers, "shared", "S1P1", title_ending=ending, passage_opening=quote)["matches"]
            self.assertEqual([row["passageId"] for row in rows], expected)

    def test_abbreviations_preserve_text_and_paper_coordinates(self):
        papers = {"a": {"full_text": [{"paragraphs": ["", "Alpha  Beta (AB); alpha beta (ab)."]}]},
                  "b": {"full_text": [{"paragraphs": ["pre-alpha beta (AB). Another basis (AB)."]}]}}
        result = survey["abbreviation_definitions"](papers, "AB")
        self.assertEqual(result["matches"], [{"passageId": "a/S1P2", "expansion": "Alpha  Beta"},
                                             {"passageId": "b/S1P1", "expansion": "Another basis"}])

    def test_quote_extension_considers_all_occurrences_and_equal_length_solutions(self):
        extend = survey["shortest_quote_extensions"]
        body = {"a": " z x y x w ", "b": " z x y ", "c": " x w u "}
        self.assertEqual(extend(body, "a", ["x"]), {"addedWords": 1, "quotes": ["y x"]})
        body = {"a": " p x y end ", "b": " p x z ", "c": " q x y other "}
        self.assertEqual(extend(body, "a", ["x"]), {"addedWords": 2, "quotes": ["p x y", "x y end"]})
        self.assertEqual(extend(body, "a", ["end"]), {"addedWords": 0, "quotes": ["end"]})
        body["d"] = " before p x y end after "
        self.assertEqual(extend(body, "a", ["x"]), {"addedWords": None, "quotes": []})
        with self.assertRaises(ValueError):
            extend(body, "a", ["absent"])

    def test_paper_coverage_separates_followups_from_unscorable_questions(self):
        def question(qid, evidence, unanswerable=False):
            return {"question_id": qid, "question": "alpha", "answers": [
                {"answer": {"evidence": evidence, "unanswerable": unanswerable}}]}
        paper = {"full_text": [{"paragraphs": ["alpha", "beta"]}], "qas": [
            question("hit", ["alpha", " "]), question("part", ["alpha", "beta"]),
            question("miss", ["beta"]), question("outside", ["caption"]),
            question("empty", [" "]), question("abstention", ["alpha"], True)]}
        lookup = survey["paper_evidence_coverage"]
        self.assertEqual(lookup("p", paper, 1)["questionIds"], {
            "complete": ["hit"], "partial": ["part"], "none": ["miss"],
            "noCompleteBodyReference": ["outside"],
            "noAnswerableReferenceWithEvidence": ["empty", "abstention"]})
        self.assertEqual(lookup("p", paper, 2)["questionIds"]["complete"], ["hit", "part", "miss"])

    def test_followup_slices_after_excluding_seen_coordinates(self):
        q = {"question_id": "q", "question": "needle"}
        paper = {"qas": [q], "full_text": [{"paragraphs": ["needle other", "needle", "third", "fourth"]}]}
        index = survey["paper_index"](paper)
        handoff = survey["indexed_handoff"]
        first = handoff("p", q, index, "bm25", (1, 1))["passages"][0]
        overlap = handoff("p", q, index, "overlap", (1, 4))["passages"]
        self.assertEqual(first["paragraph"], 2)
        self.assertEqual([r["paragraph"] for r in overlap], [1, 2, 3, 4])
        follow = handoff("p", q, index, "overlap", (1, 2), 1)["passages"]
        self.assertEqual(follow, [overlap[0], overlap[2]])
        self.assertEqual(handoff("p", q, index, "overlap", (1, 2), 99)["passages"], [])

    def test_followup_citations_use_source_coordinates(self):
        packet = {"paper": "p", "questionId": "q", "question": "Which result?", "passages": [
            {"rank": 4, "section": 2, "paragraph": 9, "text": "evidence"}]}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "packet.json"
            path.write_text(json.dumps(packet), encoding="utf8")
            read = survey["cited_packet_passage"]
            self.assertEqual(read(path, "q", "S2P9")["text"], "evidence")
            for qid, coordinate in [("q", "S1P4"), ("other", "S2P9")]:
                with self.assertRaises(ValueError):
                    read(path, qid, coordinate)
            packet["passages"] *= 2
            path.write_text(json.dumps(packet), encoding="utf8")
            with self.assertRaisesRegex(ValueError, "duplicate passage coordinate"):
                read(path, "q", "S2P9")

    def test_disjoint_pages_preserve_rank_and_original_coordinates(self):
        q = {"question_id": "q", "question": "needle"}
        paper = {"qas": [q], "full_text": [{"paragraphs": ["other", "", "needle", "also unrelated"]}]}
        def page(first, last):
            return survey["measure"]({"p": paper}, method="bm25", question_id="q", rank_range=(first, last))
        self.assertEqual(page(2, 9)["rankedParagraphs"], 3)
        rows = page(1, 1)["passages"] + page(2, 9)["passages"]
        self.assertEqual([(r["rank"], r["paragraph"], r["text"]) for r in rows],
                         [(1, 3, "needle"), (2, 1, "other"), (3, 4, "also unrelated")])
        self.assertEqual(page(4, 6)["passages"], [])


class AnnotationEvidenceTest(unittest.TestCase):
    def test_heading_evidence_preserves_repeated_sections_and_paragraph_matches(self):
        answer = {"unanswerable": False, "evidence": ["Metrics", "metrics", "Setup"]}
        question = {"question_id": "q", "answers": [{"annotation_id": "a", "answer": answer}]}
        sections = [{"section_name": "Metrics", "paragraphs": ["Setup"]},
                    {"section_name": "Setup", "paragraphs": []},
                    {"section_name": "Metrics", "paragraphs": []}]
        rows = survey["annotation_evidence"]({"p": {"qas": [question], "full_text": sections}},
                                             "p", "q", "a")["evidence"]
        self.assertEqual(rows, [{"text": "Metrics", "exactBodyLocations": [], "exactSectionHeadings": ["S1", "S3"]},
                                {"text": "metrics", "exactBodyLocations": []},
                                {"text": "Setup", "exactBodyLocations": ["S1P1"], "exactSectionHeadings": ["S2"]}])

    def test_companion_coverage_groups_copies_by_text_within_paper(self):
        answer = {"unanswerable": False, "evidence": ["Results", "A", "B", "B", "B ", "FLOAT SELECTED: X"]}
        question = {"question_id": "q", "answers": [{"annotation_id": "a", "answer": answer}]}
        paper = {"qas": [question], "figures_and_tables": [], "full_text": [
            {"section_name": "Other", "paragraphs": ["A", "B", "B", "FLOAT SELECTED: X"]},
            {"section_name": "Results", "paragraphs": ["A"]}]}
        find = survey["annotation_evidence"]
        self.assertEqual(find({"p": paper}, "p", "q", "a")["exactCompanionCoverage"],
                         {"distinctTexts": 2, "coveredTexts": 1, "outsideLocationGroups": [["S1P2", "S1P3"]]})
        export = survey["outside_section_passages"]
        self.assertEqual(export({"p": paper}, "p", "q", "a")["passages"], [{"id": "p/S1P2", "text": "B"}])
        answer["evidence"] = ["Results", "A"]
        self.assertEqual(export({"p": paper}, "p", "q", "a")["passages"], [])
        answer["evidence"] = ["A"]
        with self.assertRaisesRegex(ValueError, "no exact section heading"):
            export({"p": paper}, "p", "q", "a")
        self.assertNotIn("exactCompanionCoverage", find({"p": paper}, "p", "q", "a"))

    def test_direct_source_passage(self):
        read = survey["read_passage"]
        papers = {"p": {"full_text": [{"paragraphs": ["same", " ", "same"]}]}}
        for n, text in enumerate(("same", " ", "same"), 1):
            citation = f"p/S1P{n}"
            self.assertEqual(read(papers, citation), {"id": citation, "text": text})
        for citation in ("S1P1", "p/S0P1", "p/S1P0", "p/S01P2", "p/S2P1", "p/S1P4", "x/S1P2", ""):
            with self.subTest(citation=citation), self.assertRaises(ValueError):
                read(papers, citation)

    def test_section_passages_keep_source_numbering(self):
        read = survey["section_passages"]
        paper = {"p": {"full_text": [{"section_name": "Same", "paragraphs": []},
                                     {"section_name": "Same", "paragraphs": [" ", " text "]}]}}
        self.assertEqual(read(paper, "p", "S2"), {"paper": "p", "section": "S2", "heading": "Same",
                                                 "paragraphs": [{"id": "p/S2P2", "text": " text "}]})
        self.assertEqual(read(paper, "p", "S1")["paragraphs"], [])
        for pid, sid in [("unknown", "S2"), ("p", "S0"), ("p", "S01"), ("p", "S3"), ("p", "S2P1")]:
            with self.subTest(pid=pid, sid=sid), self.assertRaises(ValueError):
                read(paper, pid, sid)

    def test_extractive_check_preserves_all_matching_annotations_in_one_paper(self):
        def annotation(identifier, spans, evidence):
            return {"annotation_id": identifier, "answer": {"extractive_spans": spans,
                    "unanswerable": False, "evidence": [evidence]}}

        answers = [annotation("first", ["North", "WEST"], "methods paragraph"),
                   annotation("second", [" west ", "north"], "results paragraph"),
                   annotation("third", ["west", "south"], "appendix paragraph")]
        def paper(rows):
            return {"qas": [{"question_id": "q", "question": "Which regions?", "answers": rows}]}

        papers = {"A": paper(answers), "B": paper([annotation("other", ["north", "west"], "other paper")]),
                  "C": paper([annotation("prose", [], "abstract")])}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.tgz"
            data = json.dumps(papers).encode()
            with tarfile.open(path, "w:gz") as archive:
                member = tarfile.TarInfo("qasper-test-v0.3.json")
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))
            for pid, spans, status, matched in [
                ("A", ["WEST", "north", "North"], "match", ["first", "second"]),
                ("A", ["north", "south"], "mismatch", []),
                ("A", ["west"], "mismatch", []),
                ("B", ["north", "west"], "match", ["other"]),
                ("C", ["north"], "no_extractive_reference", []),
            ]:
                with self.subTest(paper=pid, spans=spans):
                    args = [sys.executable, survey["__file__"], str(path), "--extractive-answers", pid, "q"]
                    for span in spans:
                        args.extend(["--check-answer-span", span])
                    run = subprocess.run(args, capture_output=True)
                    self.assertEqual(run.returncode, 0 if matched else 3, run.stderr)
                    self.assertEqual(json.loads(run.stdout)["answerCheck"],
                                     {"status": status, "matchingAnnotationIds": matched})

    def test_joint_answer_and_citation_gate_rejects_crossed_annotations(self):
        def reference(identifier, span, evidence):
            return {"annotation_id": identifier, "answer": {
                "unanswerable": False, "extractive_spans": [span], "evidence": evidence}}

        refs = [reference("a", "north", ["Methods"]),
                reference("b", "west", ["Results", "FLOAT SELECTED: Table 1"])]
        citations = [["--check-answer-passage", "p/S1P1"],
                     ["--check-answer-passage", "p/S1P2", "--check-answer-caption", "p/1"]]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.tgz"
            for ordered in (refs, refs[::-1]):
                paper = {"full_text": [{"paragraphs": ["Methods", "Results"]}],
                         "figures_and_tables": [{"caption": "Table 1", "file": "table.png"}],
                         "qas": [{"question_id": "q", "question": "Which region?", "answers": ordered}]}
                data = json.dumps({"p": paper}).encode()
                with tarfile.open(path, "w:gz") as archive:
                    member = tarfile.TarInfo("qasper-test-v0.3.json")
                    member.size = len(data)
                    archive.addfile(member, io.BytesIO(data))
                for i, span in enumerate(("north", "west")):
                    for j, args in enumerate(citations):
                        with self.subTest(order=ordered[0]["annotation_id"], span=span, citations=args):
                            cmd = [sys.executable, survey["__file__"], str(path), "--extractive-answers", "p", "q",
                                   "--check-answer-span", span, *args]
                            result = subprocess.run(cmd, capture_output=True)
                            self.assertEqual(result.returncode, 0 if i == j else 3, result.stderr)
                            report = json.loads(result.stdout)
                            self.assertEqual(report["answerCheck"]["matchingAnnotationIds"], [refs[i]["annotation_id"]])
                            self.assertEqual(report["pairedCheck"]["matchingAnnotationIds"],
                                             [refs[i]["annotation_id"]] if i == j else [])

    def test_reference_packet_requires_one_question(self):
        first, second = ({"question_id": "q", "answers": [{"answer": {"evidence": [text]}}]}
                         for text in ("first", "second"))
        cases = [
            ({"a": [first]}, "q", 0, b'{"references":[["first"]]}\n', b""),
            ({"a": [first]}, "missing", 2, b"", b"unknown Qasper question ID"),
            ({"a": [first], "b": [second]}, "q", 2, b"", b"ambiguous Qasper question ID"),
            ({"b": [second], "a": [first]}, "q", 2, b"", b"ambiguous Qasper question ID"),
            ({"a": [first, second]}, "q", 2, b"", b"ambiguous Qasper question ID"),
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.tgz"
            for papers, question_id, status, output, diagnostic in cases:
                with self.subTest(papers=papers, question_id=question_id):
                    data = json.dumps({key: {"qas": rows} for key, rows in papers.items()}).encode()
                    with tarfile.open(path, "w:gz") as archive:
                        member = tarfile.TarInfo("qasper-test-v0.3.json")
                        member.size = len(data)
                        archive.addfile(member, io.BytesIO(data))
                    result = subprocess.run([sys.executable, survey["__file__"], str(path),
                                             "--reference-packet", question_id], capture_output=True)
                    self.assertEqual(result.returncode, status, result.stderr)
                    self.assertEqual(result.stdout, output)
                    self.assertIn(diagnostic, result.stderr)

    def test_printed_table_lookup_keeps_both_candidates_in_archive_order(self):
        captions = ["Table 1: Dataset sizes", "Figure 1: Sample", "Table 10: Other",
                    "Table 1.2 Subsection", "Table 1a: Subpanel", "TABLE 1 Test accuracy"]
        papers = {"p": {"figures_and_tables": [{"caption": text, "file": f"{i}.png"}
                                               for i, text in enumerate(captions, 1)]}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.tgz"
            data = json.dumps(papers).encode()
            with tarfile.open(path, "w:gz") as archive:
                member = tarfile.TarInfo("qasper-test-v0.3.json")
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))
            result = subprocess.check_output([sys.executable, survey["__file__"], str(path),
                                              "--caption-label", "p", "Table", "1"])
            self.assertEqual(json.loads(result)["matches"],
                             [{"captionId": f"p/{i}", "file": f"{i}.png", "caption": captions[i-1]}
                              for i in (1, 6)])

    def test_marked_caption_matches_stay_scoped_and_keep_ambiguity(self):
        texts = ["FLOAT SELECTED: Table 1", "Table 1", "FLOAT SELECTED: table 1"]
        question = {"question_id": "q", "answers": [{"annotation_id": "a",
                    "answer": {"unanswerable": False, "evidence": texts}}]}
        paper = {"qas": [question], "full_text": [{"paragraphs": ["Table 1"]}],
                 "figures_and_tables": [{"caption": "Table 1", "file": "first.png"},
                                        {"caption": "Table 1", "file": "second.png"}]}
        other = {"figures_and_tables": [{"caption": "table 1", "file": "other.png"}]}
        rows = survey["annotation_evidence"]({"p": paper, "other": other}, "p", "q", "a")["evidence"]
        self.assertEqual(rows[0]["exactCaptionMatches"], [{"index": 1, "file": "first.png"},
                                                         {"index": 2, "file": "second.png"}])
        self.assertEqual(rows[1], {"text": "Table 1", "exactBodyLocations": ["S1P1"]})
        self.assertEqual(rows[2]["exactCaptionMatches"], [])

    def test_exact_scoped_matches_and_annotation_order(self):
        find = survey["annotation_evidence"]
        answer = {"annotation_id": "a", "answer": {"unanswerable": False, "evidence": ["X", "X ", "X"]}}
        question = {"question_id": "q", "answers": [answer]}
        papers = {"p": {"qas": [question], "full_text": [{"paragraphs": ["", "X", "X"]}]}}
        evidence = find(papers, "p", "q", "a")["evidence"]
        exact = {"text": "X", "exactBodyLocations": ["S1P2", "S1P3"]}
        self.assertEqual(evidence, [exact, {"text": "X ", "exactBodyLocations": [],
                                            "whitespaceEquivalentBodyLocations": ["S1P2", "S1P3"]}, exact])
        for ids in (("other", "q", "a"), ("p", "other", "a"), ("p", "q", "other")):
            with self.assertRaises(ValueError):
                find(papers, *ids)
        question["answers"].append(answer)
        with self.assertRaisesRegex(ValueError, "found 2"):
            find(papers, "p", "q", "a")


class BoundedBatchesTest(unittest.TestCase):
    def test_previous_assignment_requires_paper_and_all_questions_in_order(self):
        def batch(paper, *questions):
            return {"paper": paper, "questionIds": list(questions)}

        previous = {"maxPacketBytes": 100, "batches": [batch("p", "a"), batch("p", "b", "c")]}
        current = {"batches": [batch("p", "b", "c"), batch("p", "a", "d"),
                               batch("p", "c", "b"), batch("q", "a")]}
        survey["mark_previous_assignments"](current, previous)
        self.assertEqual(current["previousMaxPacketBytes"], 100)
        self.assertEqual([b["previousBatchNumber"] for b in current["batches"]], [2, None, None, None])

    def test_exported_json_budget_includes_escapes_and_final_lf(self):
        papers = {"p": {"qas": [{"question_id": "q", "question": 'A "quote"?'}],
                        "full_text": [{"paragraphs": ["caf\u00e9\nnext"]}]}}
        packet = survey["combined_handoff"](papers, ["q"], selected_paper="p")
        wire = (json.dumps(packet, indent=2) + "\n").encode()
        self.assertEqual(survey["packet_bytes"](packet), wire)
        plan = survey["bounded_batches"]
        self.assertEqual(plan(papers, len(wire), include_framing=True)["batches"],
                         [{"paper": "p", "questionIds": ["q"], "packetBytes": len(wire)}])
        for compact in (False, True):
            payload = (json.dumps(packet, separators=(",", ":")) + "\n").encode() if compact else wire
            row, = plan(papers, len(payload), include_framing=True, compact=compact,
                        include_digest=True)["batches"]
            self.assertEqual(row["packetSha256"], hashlib.sha256(payload).hexdigest())
        self.assertEqual(plan(papers, len(wire) - 1, include_framing=True)["oversized"],
                         [{"paper": "p", "questionId": "q", "packetBytes": len(wire)}])

    def test_compact_budget_matches_compact_export(self):
        papers = {"p": {"qas": [{"question_id": "q", "question": "A B?"}],
                        "full_text": [{"paragraphs": ["A  B\nC"]}]}}
        packet = survey["combined_handoff"](papers, ["q"], selected_paper="p")
        compact = survey["packet_bytes"](packet, compact=True)
        self.assertEqual(json.loads(compact), packet)
        self.assertEqual(compact.count(b"\n"), 1)
        limit = len(compact)
        plan = survey["bounded_batches"]
        self.assertEqual(plan(papers, limit, include_framing=True)["assignedQuestions"], 0)
        self.assertEqual(plan(papers, limit, include_framing=True, compact=True)["batches"],
                         [{"paper": "p", "questionIds": ["q"], "packetBytes": limit}])

    def test_reference_coverage_keeps_annotation_sets_separate(self):
        evidence = {"a": [["missing"], ["one"]], "b": [["one", "two"]],
                    "c": [["one", "missing"]], "d": [["  "]]}
        qs = [{"question_id": qid, "answers": [{"answer": {"unanswerable": False, "evidence": ref}}
                                               for ref in refs]} for qid, refs in evidence.items()]
        packet = {"questions": [{"questionId": qid, "allowedPassages": ["S1P1"]} for qid in evidence],
                  "passages": [{"id": "S1P1", "text": "one"}, {"id": "S1P2", "text": "two"}]}
        packet["questions"][2]["allowedPassages"].append("S1P2")
        score = survey["batch_evidence_coverage"]
        with patch.dict(score.__globals__, combined_handoff=lambda *args, **kwargs: packet):
            report = score({"p": {"qas": qs}}, {"batches": [{"paper": "p", "questionIds": list(evidence)}]})
        self.assertEqual(report, {"noReference": 1, "completeWithinAllowed": 1, "completeOnlyInPacket": 1,
                                  "incompleteInPacket": 1, "packetOnlyQuestions": [{"paper": "p", "questionId": "b"}]})

    def test_limit_ties_oversized_barrier_and_paper_local_coordinates(self):
        rows = {"one": [("A", {1: 6}), ("B", {1: 6, 2: 4}), ("C", {3: 1}),
                        ("D", {4: 11}), ("E", {1: 6})], "two": [("F", {1: 6})]}
        plan = survey["bounded_batches"]
        def handoffs(pid, paper):
            for qid, selected in rows[pid]:
                yield {"paper": pid, "questionId": qid, "question": qid,
                       "passages": [{"section": 1, "paragraph": i, "text": "x" * n} for i, n in selected.items()]}
        with patch.dict(plan.__globals__, paper_handoffs=handoffs):
            result = plan(dict.fromkeys(rows), 10)
        self.assertEqual([(b["paper"], b["questionIds"], b["sourceBytes"]) for b in result["batches"]],
                         [("one", ["A", "B"], 10), ("one", ["C"], 1),
                          ("one", ["E"], 6), ("two", ["F"], 6)])
        self.assertEqual(result["oversized"], [{"paper": "one", "questionId": "D", "sourceBytes": 11}])
        self.assertEqual(result["assignedQuestions"], 5)


class CombinedHandoffTest(unittest.TestCase):
    def single_question_cli(self, folder, passage="One case.", answers=None):
        papers = {"p": {"qas": [{"question_id": "q", "question": "Which case?"}],
                        "full_text": [{"section_name": "Intro", "paragraphs": [passage]}]}}
        if answers is not None:
            papers["p"]["qas"][0]["answers"] = answers
        path = Path(folder) / "qasper.tar.gz"
        data = json.dumps(papers).encode()
        with tarfile.open(path, "w:gz") as archive:
            member = tarfile.TarInfo("qasper-test-v0.3.json")
            member.size = len(data)
            archive.addfile(member, io.BytesIO(data))
        return [sys.executable, survey["__file__"], str(path)]

    def test_lookup_question_digests_by_packet(self):
        with tempfile.TemporaryDirectory() as folder:
            answer = {"answer": {"evidence": ["One case."]}}
            cli = self.single_question_cli(folder, answers=[answer, answer]) + ["--corroborated-review-packet", "p"]
            plan = cli + ["--plan-review-splits", "512"]
            group, = json.loads(subprocess.check_output(plan + ["--packet-sha256", "--question-sha256"]))
            expected = (json.dumps(group["questionSha256"]) + "\n").encode()
            lookup = ["--question-digests-for", group["packetSha256"].upper()]
            self.assertEqual(subprocess.check_output(plan + lookup), expected)
            for cmd, status in [(plan + ["--question-digests-for", "0" * 64], 3),
                                (plan + ["--question-digests-for", "abc"], 2), (cli + lookup, 2)]:
                result = subprocess.run(cmd, capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (status, b""))

    def test_pinned_passage_manifest(self):
        text = "é😀\n"
        with tempfile.TemporaryDirectory() as folder:
            cli = self.single_question_cli(folder, text)
            archive_hash = hashlib.sha256(Path(cli[-1]).read_bytes()).hexdigest()
            cli += ["--passage-manifest", "--expect-archive-sha256", archive_hash]
            row = {"id": "p/S1P1", "length": 3, "textSha256": hashlib.sha256(text.encode()).hexdigest()}
            single = cli + ["--read-passage", "p/S1P1"]
            self.assertEqual(json.loads(subprocess.check_output(single)), row)
            batch = cli + ["--read-paper-positions", "p", "0", "0"]
            payload = (json.dumps([row, row]) + "\n").encode()
            self.assertEqual(subprocess.check_output(batch + ["--max-reply-bytes", str(len(payload))]), payload)
            for bad in (batch + ["--max-reply-bytes", str(len(payload) - 1)],
                        single + ["--passage-offset", "0", "--max-reply-bytes", "200"],
                        single + ["--expect-archive-sha256", "0" * 64], cli):
                r = subprocess.run(bad, capture_output=True)
                self.assertNotEqual(r.returncode, 0)
                self.assertEqual(r.stdout, b"")

    def test_batch_paper_positions(self):
        papers = {"p": {"full_text": [{"paragraphs": ["", "same"]}, {"paragraphs": [" ", "same"]}]}}
        first = {"id": "p/S1P2", "text": "same"}
        second = {"id": "p/S2P2", "text": "same"}
        self.assertEqual(survey["read_paper_positions"](papers, "p", ["1", "0", "1"]),
                         [second, first, second])
        with tempfile.TemporaryDirectory() as folder:
            cli = self.single_question_cli(folder)
            mode = cli + ["--read-paper-positions", "p"]
            row = json.loads(subprocess.check_output(cli + ["--read-paper-position", "p", "0"]))
            expected = (json.dumps([row, row]) + "\n").encode()
            for cap, status in ((len(expected), 0), (len(expected) - 1, 2)):
                reply = subprocess.run(mode + ["0", "0", "--max-reply-bytes", str(cap)], capture_output=True)
                self.assertEqual((reply.returncode, reply.stdout), (status, expected if status == 0 else b""))
            for positions in ([], ["0", "1"], ["0", "-1"], ["0", "x"]):
                bad = subprocess.run(mode + positions, capture_output=True)
                self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def test_multi_passage_cli(self):
        with tempfile.TemporaryDirectory() as folder:
            cli = self.single_question_cli(folder)
            key = "p/S1P1"
            one = json.loads(subprocess.check_output(cli + ["--read-passage", key]))
            batch = json.loads(subprocess.check_output(cli + ["--read-passages", key, "--read-passages", key]))
            self.assertEqual(batch, [one, one])
            bad = subprocess.run(cli + ["--read-passages", key, "p/S1P2"], capture_output=True)
            self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def test_passage_reply_byte_limit(self):
        with tempfile.TemporaryDirectory() as folder:
            cli = self.single_question_cli(folder, "quote\n\u96ea")
            for mode in (["--read-passage", "p/S1P1"], ["--read-passages", "p/S1P1", "p/S1P1"],
                         ["--section-passages", "p", "S1"]):
                plain = json.loads(subprocess.check_output(cli + mode))
                payload = (json.dumps(plain) + "\n").encode()
                capped = cli + mode + ["--max-reply-bytes"]
                self.assertEqual(subprocess.check_output(capped + [str(len(payload))]), payload)
                short = subprocess.run(capped + [str(len(payload) - 1)], capture_output=True)
                self.assertEqual((short.returncode, short.stdout), (2, b""))
                self.assertIn(f"requires {len(payload)} bytes".encode(), short.stderr)
            for args in (["--max-reply-bytes", "10"], ["--read-passage", "p/S1P1", "--max-reply-bytes", "-1"]):
                result = subprocess.run(cli + args, capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (2, b""))

    def test_section_reply_sizes_cli(self):
        with tempfile.TemporaryDirectory() as folder:
            cli = self.single_question_cli(folder, 'a"\n\U0001f600')
            lookup = cli + ["--section-passages", "p", "S1", "--section-reply-sizes"]
            row = subprocess.check_output(cli + ["--read-passage", "p/S1P1", "--max-reply-bytes", "4096"])
            result = {"paper": "p", "section": "S1", "heading": "Intro", "replySizes": [["p/S1P1", len(row)]]}
            expected = (json.dumps(result) + "\n").encode()
            self.assertEqual(subprocess.check_output(lookup + ["--max-reply-bytes", str(len(expected))]), expected)
            for cmd in (lookup + ["--max-reply-bytes", str(len(expected)-1)], cli + ["--section-reply-sizes"]):
                bad = subprocess.run(cmd, capture_output=True)
                self.assertEqual((bad.returncode, bad.stdout), (2, b""))
            self.single_question_cli(folder, " ")
            self.assertEqual(json.loads(subprocess.check_output(lookup))["replySizes"], [])

    def test_section_or_sizes_cli(self):
        with tempfile.TemporaryDirectory() as folder:
            cli = self.single_question_cli(folder, "evidence " * 30)
            section = cli + ["--section-passages", "p", "S1"]
            full = subprocess.check_output(section + ["--max-reply-bytes", "4096"])
            inventory = subprocess.check_output(section + ["--max-reply-bytes", "4096", "--section-reply-sizes"])
            bounded = section + ["--section-or-sizes", "--max-reply-bytes"]
            for cap, expected in ((len(full), full), (len(full)-1, inventory), (len(inventory), inventory)):
                self.assertEqual(subprocess.check_output(bounded + [str(cap)]), expected)
            for cmd in (bounded + [str(len(inventory)-1)], section + ["--section-or-sizes"],
                        bounded + ["4096", "--section-reply-sizes"], cli + ["--section-or-sizes", "--max-reply-bytes", "99"]):
                result = subprocess.run(cmd, capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (2, b""))

    def test_section_directory_pages(self):
        get = survey["section_directory"]
        papers = {pid: {"full_text": [None]*n} for pid, n in [("c", 2), ("b", 0), ("a", 1)]}
        first = {"start": 0, "end": 2, "length": 3, "papers": [["a", 1], ["b", 0]]}
        cap = len((json.dumps(first) + "\n").encode())
        self.assertEqual(get(papers, 0, cap), first)
        self.assertEqual(get(papers, 0, cap-1)["papers"], [["a", 1]])
        self.assertEqual(get(papers, 2, cap)["papers"], [["c", 2]])
        self.assertEqual(get(papers, 3, cap)["papers"], [])
        with tempfile.TemporaryDirectory() as folder:
            cli = self.single_question_cli(folder) + ["--section-directory"]
            self.assertEqual(json.loads(subprocess.check_output(cli + ["0", "--max-reply-bytes", "100"]))["papers"], [["p", 1]])
            for args in (["0"], ["2", "--max-reply-bytes", "100"], ["0", "--max-reply-bytes", "1"]):
                bad = subprocess.run(cli + args, capture_output=True)
                self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def test_bounded_passage_page(self):
        text = "a😀bcd"
        with tempfile.TemporaryDirectory() as folder:
            cmd = self.single_question_cli(folder, text) + ["--read-paper-position", "p", "0"]
            mode = cmd + ["--passage-offset", "1", "--passage-end"]
            page = {"id": "p/S1P1", "start": 1, "end": 3, "length": 5, "text": "😀b"}
            expected = (json.dumps(page) + "\n").encode()
            self.assertEqual(subprocess.check_output(mode + ["3", "--max-reply-bytes", str(len(expected))]), expected)
            short = json.loads(subprocess.check_output(mode + ["3", "--max-reply-bytes", str(len(expected)-1)]))
            self.assertEqual((short["end"], short["text"]), (2, "😀"))
            empty = json.loads(subprocess.check_output(mode + ["1", "--max-reply-bytes", "100"]))
            self.assertEqual((empty["end"], empty["length"], empty["text"]), (1, 5, ""))
            for args in (cmd + ["--passage-end", "2"], mode + ["0", "--max-reply-bytes", "100"],
                         mode + ["6", "--max-reply-bytes", "100"]):
                bad = subprocess.run(args, capture_output=True)
                self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def test_passage_page_cli(self):
        with tempfile.TemporaryDirectory() as folder:
            text = 'a"\n\U0001f600' * 11
            cli = self.single_question_cli(folder, text) + ["--read-passage", "p/S1P1", "--passage-offset"]
            offset = 0
            cap = 91
            pieces = []
            while offset < len(text):
                raw = subprocess.check_output(cli + [str(offset), "--max-reply-bytes", str(cap)])
                page = json.loads(raw)
                end = page["end"]
                self.assertEqual(page, {"id": "p/S1P1", "start": offset, "end": end, "length": len(text),
                                        "text": text[offset:end]})
                self.assertGreater(end, offset)
                self.assertLessEqual(len(raw), cap)
                if end < len(text):
                    longer = {**page, "end": end + 1, "text": text[offset:end+1]}
                    self.assertGreater(len((json.dumps(longer) + "\n").encode()), cap)
                pieces.append(page["text"])
                offset = end
            self.assertEqual("".join(pieces), text)
            eof = json.loads(subprocess.check_output(cli + [str(offset), "--max-reply-bytes", str(cap)]))
            self.assertEqual((eof["end"], eof["text"]), (offset, ""))
            for args in (["0"], ["0", "--max-reply-bytes", "1"], ["-1", "--max-reply-bytes", "100"],
                         [str(offset+1), "--max-reply-bytes", "100"]):
                bad = subprocess.run(cli + args, capture_output=True)
                self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def test_agreement_audit_queue_uses_only_first_two_workers(self):
        def question(qid, votes):
            return {"question_id": qid, "question": qid + "?",
                    "answers": [{"worker_id": w, "answer": {"unanswerable": v}} for w, v in votes]}
        qs = [question(str(i), [("", True), ("a", False), ("a", True), ("b", False)]) for i in range(5)]
        qs.extend([question("u", [("a", True), ("b", True)]),
                   question("split", [("a", True), ("b", False)]), question("one", [("a", False)])])
        papers = {"p": {"qas": qs}}
        choose = survey["agreement_audit_queue"]
        result = choose(papers, 0)
        self.assertEqual(len(result), 3)
        self.assertIn({"paper": "p", "questionId": "u", "question": "u?"}, result)
        self.assertTrue(all(set(r) == {"paper", "questionId", "question"} for r in result))
        for q in qs[:-1]:
            q["answers"].append({"worker_id": "third", "answer": {"unanswerable": False}})
        qs.reverse()
        self.assertEqual(choose(papers, 0), result)

    def test_run_scoped_audit_tickets_cli(self):
        with tempfile.TemporaryDirectory() as folder:
            answers = [{"worker_id": w, "answer": {"unanswerable": False}} for w in ("one", "two")]
            cli = self.single_question_cli(folder, answers=answers)
            queue = cli + ["--agreement-audit-queue", "0"]
            plain, = json.loads(subprocess.check_output(queue))
            for run in ('A/"\u96ea', "B"):
                tagged, = json.loads(subprocess.check_output(queue + ["--audit-run-id", run]))
                self.assertEqual(json.loads(tagged.pop("ticket")), [run, "p", "q"])
                self.assertEqual(tagged, plain)
            for cmd in (cli + ["--audit-run-id", "A"], queue + ["--audit-run-id", " "]):
                bad = subprocess.run(cmd, capture_output=True)
                self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def test_archive_pin_rejects_reused_coordinates(self):
        with tempfile.TemporaryDirectory() as folder:
            cli = self.single_question_cli(folder)
            pin = hashlib.sha256(Path(cli[-1]).read_bytes()).hexdigest()
            lookup = cli + ["--read-passages", "p/S1P1"]
            expected = subprocess.check_output(lookup)
            self.assertEqual(subprocess.check_output(lookup + ["--expect-archive-sha256", pin.upper()]), expected)
            self.single_question_cli(folder, "Revised text.")
            self.assertNotEqual(subprocess.check_output(lookup), expected)
            for value in (pin, "x" * 64, ""):
                result = subprocess.run(lookup + ["--expect-archive-sha256", value], capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (2, b""))

    def test_resume_budget_at_cli(self):
        with tempfile.TemporaryDirectory() as folder:
            cli = self.single_question_cli(folder)
            current = ["--compact-packet", "--batch-json-byte-limit", "8192"]
            previous = "--previous-batch-json-byte-limit"
            baseline = json.loads(subprocess.check_output(cli + current))
            for budget, expected_batch in [(8192, 1), (0, None)]:
                resumed = json.loads(subprocess.check_output(cli + current + [previous, str(budget)]))
                self.assertEqual(resumed.pop("previousMaxPacketBytes"), budget)
                self.assertEqual(len(resumed["batches"]), 1)
                self.assertEqual(resumed["batches"][0].pop("previousBatchNumber"), expected_batch)
                self.assertEqual(resumed, baseline)
            for options, message in [
                (current + [previous, "-1"], "must be nonnegative"),
                (["--compact-packet", previous, "1"], "requires --batch-json-byte-limit"),
            ]:
                result = subprocess.run(cli + options, capture_output=True)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, b"")
                self.assertIn(f"{previous} {message}".encode(), result.stderr)

    def test_planned_digest_checked_before_stdout_or_file_creation(self):
        with tempfile.TemporaryDirectory() as folder:
            cli = self.single_question_cli(folder)
            plan = json.loads(subprocess.check_output(cli + ["--compact-packet", "--batch-json-byte-limit",
                                                             "8192", "--packet-sha256"]))
            digest = plan["batches"][0]["packetSha256"]
            export = cli + ["--batch-packet", "p", "q", "--expected-packet-sha256", digest.upper()]
            compact = subprocess.check_output(export + ["--compact-packet"])
            self.assertEqual(hashlib.sha256(compact).hexdigest(), digest)
            target = Path(folder) / "packet.json"
            for options in ([], ["--packet-file", str(target)]):
                result = subprocess.run(export + options, capture_output=True)
                self.assertEqual(result.returncode, 3)
                self.assertEqual(result.stdout, b"")
                self.assertIn(b"Packet SHA-256 mismatch", result.stderr)
                self.assertFalse(target.exists())

    @unittest.skipUnless(shutil.which("powershell.exe"), "requires Windows PowerShell")
    def test_windows_powershell_redirected_packet_at_cli(self):
        text = "caf\u00e9 \U0001f4ca"
        packet = {"paper": "p", "questions": [{"questionId": "q", "allowedPassages": ["S1P1"]}],
                  "passages": [{"id": "S1P1", "text": text}]}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "review packet.json"
            # Supply JSON as data, including literal Unicode, to the PowerShell redirect.
            env = {**os.environ, "TEST_PACKET": json.dumps(packet, ensure_ascii=False), "TEST_OUTPUT": str(path)}
            subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                            "$env:TEST_PACKET > $env:TEST_OUTPUT"], env=env, check=True)
            self.assertTrue(path.read_bytes().startswith(b"\xff\xfe"))
            result = subprocess.check_output([sys.executable, str(Path(__file__).with_name("survey-qasper.py")),
                                              str(path), "--cited-passage", "q", "S1P1"])
            self.assertEqual(json.loads(result)["text"], text)

    def test_word_bounded_quote(self):
        check = survey["word_bounded_quote"]
        for text, quote, expected in [
            ("ACUTE-EVAL", "ACUTE-EVA", False), ("BiLSTM and LSTM.", "LSTM", True),
            ("model_id", "id", False), ("\u00e9RNN", "RNN", False),
            ("Use [v1.2]+next", "[v1.2]+", True), ("[v1x2]", "[v1.2]", False),
        ]:
            with self.subTest(text=text, quote=quote):
                self.assertEqual(check(text, quote), expected)

    def test_quote_check_respects_saved_assignment(self):
        packet = {"paper": "p", "questions": [{"questionId": "q", "allowedPassages": ["S1P1"]}],
                  "passages": [{"id": "S1P1", "text": "Alpha  beta."}, {"id": "S1P2", "text": "neighbor"}]}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "packet.json"
            path.write_text(json.dumps(packet))
            cli = [sys.executable, str(Path(__file__).with_name("survey-qasper.py")), str(path), "--cited-passage", "q"]
            for flags in [[], ["--check-quote", "Alpha", "--require-quote-match"],
                          ["--check-quote", "Alpha", "--require-distinct-quote"]]:
                local = subprocess.check_output([*cli, "S1P1", *flags])
                self.assertEqual(subprocess.check_output([*cli, "p/S1P1", *flags]), local)
                wrong = subprocess.run([*cli, "other/S1P1", *flags], capture_output=True)
                self.assertEqual((wrong.returncode, wrong.stdout), (2, b""))
                self.assertIn(b"cited paper ID differs", wrong.stderr)
            strict = ["--require-paper-id", "--check-quote", "Alpha", "--require-quote-match"]
            accepted = subprocess.check_output([*cli, "p/S1P1", *strict])
            self.assertEqual(json.loads(accepted)["quoteMatches"], True)
            for citation in ["S1P1", "/S1P1", "other/S1P1", "p/S1P2"]:
                result = subprocess.run([*cli, citation, *strict], capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (2, b""), citation)
            for excerpt, expected in [("Alpha  beta", True), ("Alpha beta", False), ("alpha", False), ("neighbor", False)]:
                result = json.loads(subprocess.check_output([*cli, "S1P1", "--check-quote", excerpt]))
                self.assertEqual(result, {"paper": "p", "questionId": "q", "passageId": "S1P1", "quoteMatches": expected})
            for quote, flags, status in [("neighbor", [], 3), ("Alph", [], 0),
                                         ("Alph", ["--word-boundaries"], 3), ("beta", ["--word-boundaries"], 0)]:
                command = [*cli, "S1P1", "--check-quote", quote, *flags]
                baseline = subprocess.check_output(command)
                gated = subprocess.run([*command, "--require-quote-match"], capture_output=True)
                self.assertEqual((gated.returncode, gated.stdout, gated.stderr), (status, baseline, b""))
            rejected = subprocess.run([*cli, "S1P2", "--check-quote", "neighbor", "--require-quote-match"], capture_output=True)
            self.assertEqual(rejected.returncode, 2)
            self.assertEqual(rejected.stdout, b"")

    def test_distinct_quote_counts_only_assigned_ids_in_each_packet_layout(self):
        texts = {"S1P1": "the cat", "S1P2": "catfish", "S1P3": "the cat"}
        assigned = ["S1P1", "S1P2"]
        packets = [
            {"questions": [{"id": "q", "passages": {k: texts[k] for k in assigned}}]},
            {"questions": [{"id": "q", "passages": assigned}], "passages": texts},
            {"questions": [{"questionId": "q", "allowedPassages": assigned}],
             "passages": [{"id": k, "text": v} for k, v in texts.items()]},
        ]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "packet.json"
            cli = [sys.executable, Path(__file__).with_name("survey-qasper.py"), path, "--cited-passage", "q"]
            for packet in packets:
                path.write_text(json.dumps({"paper": "p", **packet}))
                for cited, quote, flags, expected, status in [
                    ("S1P1", "cat", [], assigned, 3), ("S1P1", "cat", ["--word-boundaries"], ["S1P1"], 0),
                    ("S1P2", "the cat", [], ["S1P1"], 3), ("S1P1", "zebra", [], [], 3),
                ]:
                    result = subprocess.run([*cli, cited, "--check-quote", quote, "--require-distinct-quote", *flags],
                                            capture_output=True)
                    self.assertEqual(result.returncode, status)
                    self.assertEqual(json.loads(result.stdout)["matchingAssignedIds"], expected)
                rejected = subprocess.run([*cli, "S1P3", "--check-quote", "the cat", "--require-distinct-quote"],
                                          capture_output=True)
                self.assertEqual((rejected.returncode, rejected.stdout), (2, b""))

    def test_saved_packet_encoding_preserves_passage_text(self):
        text = "caf\u00e9 \U0001f4ca"
        packet = {"paper": "p", "questions": [{"id": "q", "passages": {"S1P1": text}}]}
        doc = json.dumps(packet, ensure_ascii=False)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "packet.json"
            for enc, bom in [("utf-8", b""), ("utf-8-sig", b""), ("utf-16-le", b"\xff\xfe"), ("utf-16-be", b"\xfe\xff")]:
                with self.subTest(encoding=enc):
                    path.write_bytes(bom + doc.encode(enc))
                    self.assertEqual(survey["cited_packet_passage"](path, "q", "S1P1")["text"], text)
            path.write_bytes(b"\xff\xfe{")
            with self.assertRaises(UnicodeDecodeError):
                survey["cited_packet_passage"](path, "q", "S1P1")

    def test_saved_batch_citation_checks_question_and_unique_text(self):
        packet = {"paper": "p", "questions": [{"questionId": "q", "allowedPassages": ["S1P1"]}],
                  "passages": [{"id": "S1P1", "text": " saved text "}, {"id": "S1P2", "text": "neighbor"}]}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "packet.json"
            path.write_text(json.dumps(packet))
            read = survey["cited_packet_passage"]
            self.assertEqual(read(path, "q", "S1P1")["text"], " saved text ")
            with self.assertRaisesRegex(ValueError, "for this question"):
                read(path, "q", "S1P2")
            packet["passages"].append({"id": "S1P1", "text": "conflict"})
            path.write_text(json.dumps(packet))
            with self.assertRaisesRegex(ValueError, "exactly one matching passage"):
                read(path, "q", "S1P1")

    def test_citation_must_belong_to_the_selected_question(self):
        packet = {"paper": "p", "questions": [{"questionId": "a", "allowedPassages": ["S1P1"]},
                                              {"questionId": "b", "allowedPassages": ["S2P1"]}],
                  "passages": [{"id": "S1P1"}, {"id": "S2P1"}]}
        scope = survey["batch_citation_scope"]
        for pid, expected in [("S1P1", "allowed"), ("S2P1", "other_question_only"), ("S1P10", "absent")]:
            self.assertEqual(scope(packet, "a", pid)["scope"], expected)
        for pid in ["s2p1", "S0P1", "S1P0", "S01P1", "S1P01", "S１P1", "S1P1 ", "p/S1P1", ""]:
            with self.subTest(pid=pid), self.assertRaisesRegex(ValueError, "invalid passage coordinate"):
                scope(packet, "a", pid)
        with self.assertRaisesRegex(ValueError, "outside the selected packet"):
            scope(packet, "missing", "S1P1")

    def test_planned_packet_resolves_ids_within_one_paper(self):
        papers = {pid: {"qas": [{"question_id": q, "question": q} for q in ids],
                        "full_text": [{"paragraphs": [pid]}]}
                  for pid, ids in [("left", ["x", "y", "z"]), ("right", ["x", "foreign"])]}
        combine = survey["combined_handoff"]
        packet = combine(papers, ["z", "x", "y"], selected_paper="left")
        self.assertEqual([q["questionId"] for q in packet["questions"]], ["z", "x", "y"])
        self.assertEqual(packet["passages"], [{"id": "S1P1", "text": "left"}])
        for ids in ([], ["x", "x"], ["foreign"]):
            with self.subTest(ids=ids), self.assertRaises(ValueError):
                combine(papers, ids, selected_paper="left")

    def test_repeated_wording_keeps_both_ids_and_shares_the_passage(self):
        questions = [{"question_id": qid, "question": "Which model?", "answers": []} for qid in ("q1", "q2")]
        papers = {"paper": {"full_text": [{"paragraphs": ["One model.", "   "]}], "qas": questions}}
        combine = survey["combined_handoff"]
        build_index = Mock(wraps=survey["paper_index"])
        with patch.dict(combine.__globals__, paper_index=build_index):
            report = combine(papers, ["q2", "q1"])
        build_index.assert_called_once_with(papers["paper"])
        self.assertEqual([row["questionId"] for row in report["questions"]], ["q2", "q1"])
        self.assertEqual([row["allowedPassages"] for row in report["questions"]], [["S1P1"], ["S1P1"]])
        self.assertEqual(report["passages"], [{"id": "S1P1", "text": "One model."}])
        self.assertEqual(survey["retrieval_cache_keys"](papers)["bodyIndexInput"], {
            "builtPerQuestion": {"paragraphs": 2, "utf8Bytes": 20},
            "builtPerPaper": {"paragraphs": 1, "utf8Bytes": 10}})


class EvidenceFoldTest(unittest.TestCase):
    def test_wording_can_link_evidence_groups(self):
        def paper(question, text):
            answer = {"unanswerable": False, "evidence": [text]}
            return {"full_text": [{"paragraphs": [text]}],
                    "qas": [{"question": question, "answers": [{"answer": answer}]}]}
        papers = {"a": paper("first", "shared"), "b": paper("Which  model?", "shared"),
                  "c": paper("WHICH model?", "third"), "d": paper("shared", "fourth")}
        self.assertEqual(survey["evidence_folds"](papers)["components"], 3)
        grouped = survey["evidence_folds"](papers, group_wording=True)
        self.assertEqual(grouped["components"], 2)
        self.assertEqual(grouped["folds"][0]["papers"], ["a", "b", "c"])

    def test_transitive_overlap_and_input_order(self):
        def paper(*texts):
            answer = {"unanswerable": False, "evidence": list(texts)}
            return {"full_text": [{"paragraphs": list(texts)}], "qas": [{"answers": [{"answer": answer}]}]}
        papers = {"a": paper("one"), "b": paper("one", "two"), "c": paper("two"), "d": paper("three")}
        partition = survey["evidence_folds"](papers)
        self.assertEqual(partition, survey["evidence_folds"](dict(reversed(papers.items()))))
        self.assertEqual(partition["components"], 2)
        self.assertEqual(partition["folds"][0]["papers"], ["a", "b", "c"])
        self.assertEqual(partition["folds"][1]["papers"], ["d"])


class QuoteScopeTest(unittest.TestCase):
    def test_neighbor_prefix_for_exact_duplicate_locations(self):
        lookup = survey["neighboring_prefix"]
        paper = {"full_text": [{"paragraphs": ["One shared", "repeat", "same long one"]},
                               {"paragraphs": ["One", "repeat", "same long two"]},
                               {"paragraphs": ["other", " repeat", "ignored"]}]}
        self.assertEqual(lookup(paper, "S1P2"), {"paragraph": "S1P2",
                         "exactTextLocations": ["S1P2", "S2P2"],
                         "neighbor": {"side": "previous", "wordCount": 2, "quote": "One shared"}})
        self.assertEqual(lookup(paper, "S2P2")["neighbor"],
                         {"side": "next", "wordCount": 3, "quote": "same long two"})
        self.assertIsNone(lookup(paper, "S3P2")["neighbor"])
        paper = {"full_text": [{"paragraphs": ["A", "x", "B"]}, {"paragraphs": ["C", "x", "D"]}]}
        self.assertEqual(lookup(paper, "S2P2")["neighbor"]["side"], "previous")
        paper = {"full_text": [{"paragraphs": ["x", "", "after"]}, {"paragraphs": ["x"]}]}
        self.assertIsNone(lookup(paper, "S1P1")["neighbor"])
        with self.assertRaisesRegex(ValueError, "unknown nonblank"):
            lookup(paper, "S1P2")

    def test_exact_paragraph_cli_preserves_whitespace_and_scope(self):
        def paper(rows):
            return {"title": "Shared title", "full_text": [{"paragraphs": rows}], "qas": []}
        multiline = 'quote "one"\r\n雪'
        papers = {"a": paper(["", "a b", "a  b", "a b c"]), "b": paper(["a b", multiline])}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "papers.tgz"
            data = json.dumps(papers).encode()
            with tarfile.open(path, "w:gz") as archive:
                member = tarfile.TarInfo("qasper-test-v0.3.json")
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))
            cmd = [sys.executable, Path(__file__).with_name("survey-qasper.py"), path, "--locate-quote", "a b"]
            title_cmd = cmd[:-2] + ["--locate-title-opening", "shared", "--at-coordinate", "S1P2"]
            for extra, expected_count in [([], 2), (["--with-passage-opening", "a"], 1),
                                          (["--with-passage-opening", "absent"], 0)]:
                plain = subprocess.check_output(title_cmd + extra)
                gated = subprocess.run(title_cmd + extra + ["--require-unique-paragraph"], capture_output=True)
                self.assertEqual(len(json.loads(plain)["matches"]), expected_count)
                self.assertEqual((gated.returncode, gated.stdout, gated.stderr),
                                 (0 if expected_count == 1 else 3, plain, b""))
            def lookup(*args):
                return json.loads(subprocess.check_output(cmd + list(args)))
            self.assertEqual(lookup()["matchingParagraphs"], ["a/S1P2", "a/S1P3", "a/S1P4", "b/S1P1"])
            self.assertEqual(lookup("--at-coordinate", "S1P3")["matchingParagraphs"], ["a/S1P3"])
            self.assertEqual(lookup("--word-boundaries")["matchingParagraphs"], ["a/S1P2", "a/S1P4", "b/S1P1"])
            for prefix, code, ids in [("a ", 3, ["a/S1P2", "a/S1P3", "a/S1P4"]),
                                      ("a  ", 0, ["a/S1P3"]), ("b", 3, []), ("A", 3, [])]:
                run = subprocess.run(cmd[:-1] + [prefix, "a", "--literal-opening", "--require-unique-paragraph"],
                                     capture_output=True)
                self.assertEqual((run.returncode, json.loads(run.stdout)["matchingParagraphs"]), (code, ids))
            for prefix, suffix, expected in [("a ", "b", ["a/S1P2", "a/S1P3"]),
                                              ("a b", "b", []), ("a b", " c", ["a/S1P4"]),
                                              ("a b", " C", []), ("a", "b ", [])]:
                run = subprocess.run(cmd[:-1] + [prefix, "a", "--literal-opening", "--literal-ending", suffix,
                                                 "--require-unique-paragraph"], capture_output=True)
                report = json.loads(run.stdout)
                self.assertEqual((report["matchingParagraphs"], report["literalEnding"]), (expected, suffix))
                self.assertEqual(run.returncode, 0 if len(expected) == 1 else 3)
            invalid = subprocess.run(cmd + ["--literal-ending", "b"], capture_output=True)
            self.assertEqual((invalid.returncode, invalid.stdout), (2, b""))
            # A punctuation boundary is allowed, but an embedded word prefix is not.
            punct = cmd[:-1] + ["one", "b", "--word-boundaries", "--require-unique-paragraph"]
            self.assertEqual(json.loads(subprocess.check_output(punct))["matchingParagraphs"], ["b/S1P2"])
            for second, code in [("quote", 0), ("quot", 3), ("a b", 3)]:
                paired = subprocess.run(punct + ["--also-contains", second], capture_output=True)
                self.assertEqual(paired.returncode, code)
                self.assertEqual(json.loads(paired.stdout)["matchingParagraphs"], ["b/S1P2"] if code == 0 else [])
            prefix = subprocess.run(cmd[:-1] + ["on", "b", "--word-boundaries", "--require-unique-paragraph"],
                                    capture_output=True)
            self.assertEqual((prefix.returncode, json.loads(prefix.stdout)["matchingParagraphs"]), (3, []))
            self.assertEqual(lookup("--at-coordinate", "S1P3", "--exact-paragraph")["matchingParagraphs"], [])
            self.assertEqual(lookup("--at-coordinate", "S1P1", "--quote-summary")["uniquePaper"], "b")
            for coordinate in ("S0P1", "S1P01", "a/S1P2"):
                invalid = subprocess.run(cmd + ["--at-coordinate", coordinate], capture_output=True)
                self.assertEqual((invalid.returncode, invalid.stdout), (2, b""))
            self.assertEqual(lookup("--exact-paragraph")["matchingParagraphs"], ["a/S1P2", "b/S1P1"])
            self.assertEqual(lookup("a", "--exact-paragraph", "--quote-summary")["uniqueParagraph"], "a/S1P2")
            source = Path(folder) / "quoted passage.txt"
            file_cmd = cmd[:-2] + ["--locate-quote-file", source, "b", "--exact-paragraph", "--quote-summary"]
            source.write_bytes(multiline.encode("utf-8-sig"))
            self.assertEqual(json.loads(subprocess.check_output(file_cmd))["uniqueParagraph"], "b/S1P2")
            source.write_bytes((multiline + "\n").encode())
            self.assertEqual(json.loads(subprocess.check_output(file_cmd))["matchingParagraphCount"], 0)
            for flags, expected in [([], 3), (["a", "--exact-paragraph"], 0), (["--quote-summary"], 3)]:
                regular = subprocess.check_output(cmd + flags)
                gated = subprocess.run(cmd + flags + ["--require-unique-paragraph"], capture_output=True)
                self.assertEqual((gated.returncode, gated.stdout, gated.stderr), (expected, regular, b""))
            missing = subprocess.run(file_cmd + ["--require-unique-paragraph"], capture_output=True)
            self.assertEqual(missing.returncode, 3)
            self.assertEqual(json.loads(missing.stdout)["matchingParagraphCount"], 0)
            source.write_bytes(b"\xff")
            failed = subprocess.run(file_cmd, capture_output=True)
            self.assertEqual((failed.returncode, failed.stdout), (2, b""))
            self.assertIn(b"could not read quote file", failed.stderr)
            bad = subprocess.run(cmd + ["--exact-paragraph", "--also-contains", "c"], capture_output=True)
            self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def test_quote_summary_distinguishes_paper_and_paragraph(self):
        for matches, paper_count, paper, paragraph in [
            ([], 0, None, None),
            (["a/S1P1"], 1, "a", "a/S1P1"),
            (["a/S1P1", "a/S2P1"], 1, "a", None),
            (["a/S1P1", "b/S1P1"], 2, None, None),
        ]:
            with self.subTest(matches=matches):
                self.assertEqual(survey["quote_match_summary"](iter(matches)), {
                    "matchingPaperCount": paper_count, "matchingParagraphCount": len(matches),
                    "uniquePaper": paper, "uniqueParagraph": paragraph})

    def test_paragraph_opening_stays_anchored_for_ordered_quotes(self):
        body = survey["quote_body"]({"full_text":[{"paragraphs":["x a b","  a  x a b","a b","ab b"]}]})
        locate = survey["quote_locations"]
        self.assertEqual(locate(body, ["a"], opening_only=True), ["S1P2","S1P3"])
        self.assertEqual(locate(body, ["a"], ["b"], ordered=True, max_gap_words=0,
                                opening_only=True), ["S1P3"])

    def test_two_excerpts_must_match_one_paragraph(self):
        body = survey["quote_body"]({"full_text": [{"paragraphs": [
            "alpha beta", "gamma alpha", "alphas gamma", "gamma  alpha"]}]})
        locate = survey["quote_locations"]
        self.assertEqual(locate(body, ["alpha"], ["gamma"]), ["S1P2", "S1P4"])
        self.assertEqual(locate(body, ["beta"], ["gamma"]), [])
        self.assertEqual(locate(body, ["alpha"]), ["S1P1", "S1P2", "S1P4"])

    def test_ordered_excerpts_require_distinct_word_positions(self):
        body = survey["quote_body"]({"full_text": [{"paragraphs": ["a b", "b a b", "a a"]}]})
        locate = survey["quote_locations"]
        self.assertEqual(locate(body, ["a"], ["b"], ordered=True), ["S1P1", "S1P2"])
        self.assertEqual(locate(body, ["a"], ["a"], ordered=True), ["S1P3"])
        self.assertEqual(locate(body, ["a", "b"], ["b"], ordered=True), [])

    def test_excerpt_capacity_keeps_each_answer_span_intact(self):
        capacity = survey["excerpt_capacity"]
        words = "a a b x x c x x d".split()
        self.assertEqual(capacity(words, {"a", "b"}, 2), "one")
        self.assertEqual(capacity(words, {"a", "b", "d"}, 2), "two")
        self.assertEqual(capacity(words, {"b", "c", "d"}, 2), "moreThanTwo")
        self.assertEqual(capacity(words, {"a a b"}, 2), "spanTooLong")

    def test_ordered_excerpts_limit_intervening_words(self):
        body = survey["quote_body"]({"full_text": [{"paragraphs": ["a x a b", "a x b", "a x y b", "a b b"]}]})
        locate = survey["quote_locations"]
        self.assertEqual(locate(body, ["a"], ["b"], ordered=True, max_gap_words=0), ["S1P1", "S1P4"])
        self.assertEqual(locate(body, ["a"], ["b"], ordered=True, max_gap_words=1), ["S1P1", "S1P2", "S1P4"])
        self.assertEqual(locate(body, ["a", "b"], ["b"], ordered=True, max_gap_words=0), ["S1P4"])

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
