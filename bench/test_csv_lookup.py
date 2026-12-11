import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path


audit = runpy.run_path(str(Path(__file__).with_name("check-csv-lookup.py")))["audit"]


class LookupTest(unittest.TestCase):
    def test_verify_field_checks_only_unique_rows_and_preserves_literal_values(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "q.csv", Path(root) / "l.csv"
            queue.write_text("k,claim\na,01\na,1\na,\nb,\nc,x\nd,x\n,x\n")
            lookup.write_text("k,value\na,01\nb,\nc,x\nc,x\n,x\n")
            for indexed in (False, True):
                report = audit(queue, lookup, ["k"], verify_field=("claim", "value"), index_queue=indexed)
                self.assertEqual(report.pop("uniqueMatchEvidence"), {"agree": 1, "differ": 1, "missingValue": 2})
                self.assertEqual(report, audit(queue, lookup, ["k"], index_queue=indexed))
            script = Path(__file__).with_name("check-csv-lookup.py")
            args = [sys.executable, script, queue, lookup, "--key", "k", "--verify-field", "claim", "value"]
            self.assertEqual(subprocess.run(args, capture_output=True).returncode, 3)
            queue.write_text("k,claim\na,01\n")
            self.assertEqual(subprocess.run(args, capture_output=True).returncode, 0)

    def test_retry_ids_include_all_unverified_tickets_in_order(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "queue.csv", Path(root) / "lookup.csv"
            lookup.write_text("k,value\na,ok\nb,\nc,x\nc,x\n")
            queue.write_text("id,k,claim\n01,a,ok\n1,a,bad\n2,c,x\n3,b,\n4,d,y\n5,,x\n6,a,ok\n")
            for indexed in (False, True):
                report = audit(queue, lookup, ["k"], verify_field=("claim", "value"), retry_ids="id", index_queue=indexed)
                self.assertEqual(report["retryIds"], ["1", "2", "3", "4", "5"])
            with self.assertRaisesRegex(ValueError, "requires --verify-field"):
                audit(queue, lookup, ["k"], retry_ids="id")
            for ids, error in ((["01", "01"], "duplicate ID"), (["01", ""], "empty ID")):
                queue.write_text("id,k,claim\n" + "".join(f"{ticket},a,ok\n" for ticket in ids))
                with self.assertRaisesRegex(ValueError, error):
                    audit(queue, lookup, ["k"], verify_field=("claim", "value"), retry_ids="id")

    def test_component_diagnosis_preserves_exact_counts_in_both_index_modes(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "q.csv", Path(root) / "l.csv"
            queue.write_text("a,b\nA,y\nA,y\nA,x\nC,x\ny,A\n,z\n")
            lookup.write_text("c,d\nA,x\nB,y\nA,x\nC,\n")
            for indexed in (False, True):
                args = (queue, lookup, ["a", "b"], ["c", "d"])
                result = audit(*args, diagnose_components=True, index_queue=indexed)
                self.assertEqual(result.pop("unmatchedByComponent"),
                                 {"allPresentSeparately": 2, "someAbsent": 2})
                self.assertEqual(result, audit(*args, index_queue=indexed))
            with self.assertRaisesRegex(ValueError, "composite key"):
                audit(queue, lookup, ["a"], ["c"], diagnose_components=True)

    def test_padding_diagnosis_preserves_exact_results_and_counts_collisions(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "queue.csv", Path(root) / "lookup.csv"
            queue.write_text("k,site\n A,x\n A,x\nB,x\nC,x\n ,x\n,x\nD,x\n")
            lookup.write_text("id,site\nA,x\nB ,x\n B,x\nc,x\nD,x\n")
            for indexed in (False, True):
                args = (queue, lookup, ["k", "site"], ["id", "site"])
                report = audit(*args, diagnose_padding=True, index_queue=indexed)
                self.assertEqual(report.pop("unmatchedAfterTrimming"),
                                 {"incomplete": 1, "zeroMatches": 1, "oneMatch": 2, "multipleMatches": 1})
                self.assertEqual(report, audit(*args, index_queue=indexed))

    def test_one_match_ids_verify_individual_ticket_decisions(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "queue.csv", Path(root) / "lookup.csv"
            queue.write_text("ticket,answer\nT6,CLT\nT5,LAX\nT4,CLT\nT7,\nT8,ORD\n")
            lookup.write_text("dest\nCLT\nLAX\nLAX\n")
            for indexed in (False, True):
                report = audit(queue, lookup, ["answer"], ["dest"], one_match_ids="ticket",
                               ambiguous_ids="ticket", index_queue=indexed)
                self.assertEqual(report["oneMatchIds"], ["T6", "T4"])
                self.assertEqual(report["ambiguousIds"], ["T5"])
                self.assertEqual(report["incompleteQueueKeys"], 1)
                self.assertEqual(report["zeroMatches"], 1)
            queue.write_text("ticket,answer\nT4,CLT\nT4,ORD\n")
            with self.assertRaisesRegex(ValueError, "duplicate ID"):
                audit(queue, lookup, ["answer"], ["dest"], one_match_ids="ticket")

    def test_one_match_pairs_keep_shared_targets_and_validate_unmatched_ids(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "queue.csv", Path(root) / "lookup.csv"
            queue.write_text("ticket,answer\nT6,CLT\nT5,LAX\nT4,CLT\nT7,\nT8,ORD\nT9,BOS\n")
            lookup.write_text("record,dest\nR2,BOS\nR83,LAX\nR71,CLT\nR29,LAX\nR3,\n")
            for indexed in (False, True):
                report = audit(queue, lookup, ["answer"], ["dest"], one_match_pairs=("ticket", "record"),
                               index_queue=indexed)
                self.assertEqual(report["oneMatchPairs"], [["T6", "R71"], ["T4", "R71"], ["T9", "R2"]])
                self.assertEqual(len(report["oneMatchPairs"]), report["oneMatch"])
            with lookup.open("a") as stream:
                stream.write("R3,unused\n")
            with self.assertRaisesRegex(ValueError, "duplicate ID"):
                audit(queue, lookup, ["answer"], ["dest"], one_match_pairs=("ticket", "record"), index_queue=True)

    def test_reviewed_keys_filter_only_shortlists_using_complete_queue_tuples(self):
        with tempfile.TemporaryDirectory() as root:
            q, d, done = [Path(root) / name for name in ("q.csv", "d.csv", "done.csv")]
            q.write_text("site,id\nA,x\nA,x\nB,x\nB,y\nB,y\nB,z\nA,\n")
            d.write_text("s,k\nB,z\n")
            done.write_text("id,site\nx,A\nx,A\nz,B\n,A\n")
            for indexed in (False, True):
                report = audit(q, d, ["site", "id"], ["s", "k"], top_unmatched=2,
                               cover_unmatched=4, reviewed_keys=done, index_queue=indexed)
                self.assertEqual(report["reviewedUnmatched"], {"keys": 1, "rows": 2, "remainingKeys": 2})
                self.assertEqual(report["zeroMatches"], 5)
                self.assertEqual(report["distinctUnmatchedKeys"], 3)
                self.assertEqual(report["oneMatch"], 1)
                expected = [{"key": ["B", "y"], "rows": 2}, {"key": ["B", "x"], "rows": 1}]
                self.assertEqual(report["topUnmatched"], expected)
                self.assertEqual(report["unmatchedCoverage"], {"targetRows": 4, "coveredRows": 3,
                                                               "targetReached": False, "keys": expected})
            with self.assertRaisesRegex(ValueError, "requires --top-unmatched"):
                audit(q, d, ["id"], reviewed_keys=done)

    def test_cover_unmatched_stops_at_target_and_reports_shortfall(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "queue.csv", Path(root) / "lookup.csv"
            queue.write_text("id\nB\nB\nA\nA\nC\nD\n\n")
            lookup.write_text("id\nD\n")
            for indexed in (False, True):
                for target, keys, total in [(2, ["A"], 2), (3, ["A", "B"], 4), (6, ["A", "B", "C"], 5)]:
                    result = audit(queue, lookup, ["id"], cover_unmatched=target, index_queue=indexed)
                    coverage = result["unmatchedCoverage"]
                    self.assertEqual([row["key"][0] for row in coverage["keys"]], keys)
                    self.assertEqual(coverage["coveredRows"], total)
                    self.assertEqual(coverage["targetReached"], total >= target)
            with self.assertRaisesRegex(ValueError, "positive"):
                audit(queue, lookup, ["id"], cover_unmatched=0)

    def test_one_match_counts_are_queue_row_weights_in_lookup_order(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "queue.csv", Path(root) / "lookup.csv"
            queue.write_text("key\nB\nX\nB\nA\n\nZ\n")
            lookup.write_text("id,key\nr1,A\nr2,B\nr3,X\nr4,X\nr5,Y\n")
            for indexed in (False, True):
                result = audit(queue, lookup, ["key"], one_match_counts="id", index_queue=indexed)
                self.assertEqual(result["oneMatchCounts"], [["r1", 1], ["r2", 2]])
                self.assertEqual(result["oneMatch"], 3)
                self.assertNotIn("oneMatchPairs", result)
            with lookup.open("a") as stream:
                stream.write("r5,unused\n")
            with self.assertRaisesRegex(ValueError, "duplicate ID"):
                audit(queue, lookup, ["key"], one_match_counts="id")

    def test_distinguishing_field_requires_all_candidates_to_have_unique_nonempty_values(self):
        with tempfile.TemporaryDirectory() as root:
            q, d = Path(root) / "q.csv", Path(root) / "d.csv"
            q.write_text("key\nA\nA\nB\nC\nD\nF\nG\n")
            d.write_text("other,clue\nA,01\nA,1\nB,x\nB,x\nC,\nC,z\nD,z\nE,x\nE,y\nF,\nF,z\nF,z\nG,\nG,\n")
            for indexed in (False, True):
                report = audit(q, d, ["key"], ["other"], distinguish_by="clue", index_queue=indexed)
                self.assertEqual(report["distinguishingField"], {
                    "column": "clue", "ambiguousKeys": 5, "fullyDistinguishedKeys": 1,
                    "fullyDistinguishedQueueRows": 2, "ambiguousLookupRows": 11,
                    "uniquelyIdentifiableLookupRows": 3, "partiallyDistinguishedKeys": 1,
                    "unresolvedKeys": {"missingOnly": 2, "repeatedNonemptyOnly": 1, "missingAndRepeatedNonempty": 1},
                })
                self.assertEqual(report["multipleMatches"], 6)
            with self.assertRaisesRegex(ValueError, "expected exactly one header"):
                audit(q, d, ["key"], ["other"], distinguish_by="absent")

    def test_ambiguous_ids_follow_queue_order(self):
        with tempfile.TemporaryDirectory() as root:
            q, d = Path(root) / "q.csv", Path(root) / "d.csv"
            q.write_text("id,key\n07,A\n02,B\n05,A\n03,\n04,C\n")
            d.write_text("other\nB\nA\nA\n")
            for indexed in (False, True):
                report = audit(q, d, ["key"], ["other"], ambiguous_ids="id", index_queue=indexed)
                self.assertEqual(report["ambiguousIds"], ["07", "05"])
            for invalid in ("07", ""):
                q.write_text(f'id,key\n07,"A\nA"\n\n{invalid},B\n')
                reason = "duplicate ID" if invalid else "empty ID"
                with self.assertRaisesRegex(ValueError, rf"q\.csv:5: {reason}, expected unique nonempty"):
                    audit(q, d, ["key"], ["other"], ambiguous_ids="id")

    def test_rank_complete_composite_keys_only_when_requested(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "queue.csv", Path(root) / "lookup.csv"
            queue.write_text("a,b\nB,C\nA,D\nB,C\nA,D\nA,C\n,D\nX,Y\n")
            lookup.write_text("c,d\nX,Y\nX,Y\n")
            args = queue, lookup, ["a", "b"], ["c", "d"]
            baseline = audit(*args)
            self.assertEqual(baseline["zeroMatches"], 5)
            self.assertEqual(baseline["incompleteQueueKeys"], 1)
            self.assertNotIn("topUnmatched", baseline)
            ranked = audit(*args, top_unmatched=1)
            self.assertEqual(ranked.pop("distinctUnmatchedKeys"), 3)
            self.assertEqual(ranked.pop("topUnmatched"), [{"key": ["A", "D"], "rows": 2}])
            self.assertEqual(ranked, baseline)
            with self.assertRaisesRegex(ValueError, "nonnegative"):
                audit(*args, top_unmatched=-1)

    def test_rank_expansion_by_extra_output_rows(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "q.csv", Path(root) / "d.csv"
            queue.write_text("id\nB\nB\nB\nA\nC\nD\n\n")
            lookup.write_text("id\nA\nA\nA\nA\nB\nB\nC\nE\nE\n")
            baseline = audit(queue, lookup, ["id"])
            report = audit(queue, lookup, ["id"], top_expansion=1)
            self.assertEqual(report.pop("extraMatchRows"), 6)
            self.assertEqual(report.pop("topExpansion"),
                             [{"key": ["A"], "queueRows": 1, "lookupRows": 4, "extraRows": 3}])
            self.assertEqual(report, baseline)
            with self.assertRaisesRegex(ValueError, "nonnegative"):
                audit(queue, lookup, ["id"], top_expansion=-1)

    def test_self_lookup_reads_once_only_for_identical_key_columns(self):
        with tempfile.TemporaryDirectory() as root:
            path, other = Path(root) / "queue.csv", Path(root) / "copy.csv"
            path.write_text("a,b\nX,Y\nX,Y\nY,X\n,Z\n")
            other.write_bytes(path.read_bytes())
            options = dict(top_expansion=2, distinct_keys=True, top_unmatched=2)
            for columns, expected_reads in [(["a", "b"], 1), (["b", "a"], 2)]:
                expected = audit(path, other, ["a", "b"], columns, **options)
                reads = []
                original = audit.__globals__["keys"]

                def tracked(source, fields):
                    reads.append(source)
                    return original(source, fields)

                with patch.dict(audit.__globals__, keys=tracked):
                    actual = audit(path, path, ["a", "b"], columns, **options)
                self.assertEqual(actual, expected)
                self.assertEqual(len(reads), expected_reads)

    def test_queue_index_counts_unrequested_and_incomplete_lookup_rows(self):
        with tempfile.TemporaryDirectory() as root:
            q, d = Path(root) / "queue.csv", Path(root) / "lookup.csv"
            d.write_text("dst\nB\nB\nA\nA\n\nC\n")
            for body in ("src\nA\nA\nX\n\n", "src\n"):
                q.write_text(body)
                args = q, d, ["src"], ["dst"]
                options = dict(top_unmatched=3, top_expansion=3)
                report = audit(*args, index_queue=True, **options)
                self.assertEqual(report, audit(*args, **options))
                self.assertEqual((report["lookupRows"], report["incompleteLookupKeys"]), (6, 1))
            with self.assertRaisesRegex(ValueError, "full lookup"):
                audit(q, d, ["src"], ["dst"], index_queue=True, distinct_keys=True)

    def test_distinct_keys_count_intersection_once(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "q.csv", Path(root) / "d.csv"
            queue.write_text('id\nA\nA\nB\nC\nC\n""\n')
            lookup.write_text('id\nA\nA\nB\nD\n""\n')
            plain = audit(queue, lookup, ["id"])
            report = audit(queue, lookup, ["id"], distinct_keys=True)
            self.assertEqual(report.pop("distinctKeys"), {"queue": 3, "lookup": 3, "matched": 2})
            self.assertEqual(report, plain)
            queue.write_text("id\n")
            self.assertEqual(audit(queue, lookup, ["id"], distinct_keys=True)["distinctKeys"],
                             {"queue": 0, "lookup": 3, "matched": 0})

    def test_require_one_match_exit_and_report(self):
        script = Path(__file__).with_name("check-csv-lookup.py")
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "q.csv", Path(root) / "d.csv"
            lookup.write_text('id\nA\nB\nB\n""\n')
            cmd = [sys.executable, str(script), str(queue), str(lookup), "--key", "id"]
            for body, status in [("", 0), ("A\nA\n", 0), ("A\n\n", 3), ("C\n", 3), ("B\n", 3), ('""\n', 3)]:
                with self.subTest(body=body):
                    queue.write_text("id\n" + body)
                    plain = subprocess.run(cmd, capture_output=True)
                    gated = subprocess.run(cmd + ["--require-one-match"], capture_output=True)
                    self.assertEqual(plain.returncode, 0)
                    self.assertEqual((gated.returncode, gated.stdout, gated.stderr), (status, plain.stdout, b""))
            queue.write_text("id\nA,B\n")
            broken = subprocess.run(cmd + ["--require-one-match"], capture_output=True)
            self.assertEqual((broken.returncode, broken.stdout), (1, b""))

    def test_lookup_ids_only_for_queued_ambiguous_keys(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "q.csv", Path(root) / "l.csv"
            queue.write_text("key,qid\nA,q1\nB,q2\n,q3\n")
            lookup.write_text("other,lid\nA,l4\nZ,l1\nB,l5\nZ,l2\nA,l3\n,l6\n,l7\n")
            for indexed in (True, False):
                report = audit(queue, lookup, ["key"], ["other"], index_queue=indexed,
                               ambiguous_ids="qid", ambiguous_lookup_ids="lid")
                self.assertEqual(report["ambiguousIds"], ["q1"])
                self.assertEqual(report["ambiguousLookupIds"], ["l4", "l3"])
            with lookup.open("a") as stream:
                stream.write("Z,l1\n")
            with self.assertRaisesRegex(ValueError, "unique nonempty"):
                audit(queue, lookup, ["key"], ["other"], ambiguous_lookup_ids="lid")

    def test_optional_lookup_gate(self):
        script = Path(__file__).with_name("check-csv-lookup.py")
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "q.csv", Path(root) / "l.csv"
            lookup.write_text("id\nA\nB\nB\n")
            cmd = [sys.executable, str(script), str(queue), str(lookup), "--key", "id"]
            gate = ["--require-at-most-one-match"]
            for body, expected in [("", 0), ("A\nA\nC\n\n", 0), ("B\n", 3)]:
                with self.subTest(body=body):
                    queue.write_text("id\n" + body)
                    plain = subprocess.run(cmd, capture_output=True, check=True)
                    gated = subprocess.run(cmd + gate, capture_output=True)
                    self.assertEqual((gated.returncode, gated.stdout, gated.stderr),
                                     (expected, plain.stdout, b""))
            both = subprocess.run(cmd + gate + ["--require-one-match"], capture_output=True)
            self.assertEqual((both.returncode, both.stdout), (2, b""))

    def test_blank_single_column_record_matches_quoted_empty(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "queue.csv", Path(root) / "lookup.csv"
            for sep in (b"\n", b"\r\n"):
                for empty in (b"", b'""'):
                    contents = sep.join((b"id", b"A", empty, b""))
                    queue.write_bytes(contents)
                    lookup.write_bytes(contents)
                    result = audit(queue, lookup, ["id"], distinct_keys=True)
                    self.assertEqual((result["queueRows"], result["lookupRows"]), (2, 2))
                    self.assertEqual((result["incompleteQueueKeys"], result["incompleteLookupKeys"]), (1, 1))
                    self.assertEqual(result["distinctKeys"], {"queue": 1, "lookup": 1, "matched": 1})
