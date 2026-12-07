import runpy
import unittest
import warnings
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

compare = runpy.run_path(str(Path(__file__).with_name("compare-zip-builds.py")))["compare"]


def archive(rows, method):
    stream = BytesIO()
    with ZipFile(stream, "w", compression=method) as book, warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Duplicate name:")
        for name, payload in rows:
            book.writestr(name, payload)
    return stream


class ZipComparisonTest(unittest.TestCase):
    def test_unique_names_gate_on_reordered_duplicate_payloads(self):
        rows = [("x", "a"), ("x", "b")]
        first = archive(rows, ZIP_STORED)
        second = archive(rows[::-1], ZIP_STORED)
        self.assertEqual(compare(first, second)["changedPayloads"], 2)
        distinct = archive([("x", "a"), ("X", "b")], ZIP_STORED)
        for side, old, new in [("before", first, distinct), ("after", distinct, second)]:
            with self.assertRaisesRegex(ValueError, f"{side} archive repeats member name 'x'"):
                compare(old, new, require_unique_names=True)
        self.assertEqual(compare(distinct, distinct, require_unique_names=True), compare(distinct, distinct))

    def test_member_sizes_for_each_available_side(self):
        old = archive([("d", "keep"), ("d", "a" * 120), ("gone", "")], ZIP_DEFLATED)
        new = archive([("d", "keep"), ("d", "b" * 220), ("new", "")], ZIP_STORED)
        report = compare(old, new, changed_members="*", unpaired_members="*", member_sizes=True)
        self.assertEqual(report["changedMembers"], [
            {"member": "d", "occurrence": 2, "beforeBytes": 120, "afterBytes": 220}])
        self.assertEqual(report["removedMembers"], [{"member": "gone", "occurrence": 1, "beforeBytes": 0}])
        self.assertEqual(report["addedMembers"], [{"member": "new", "occurrence": 1, "afterBytes": 0}])

    def test_pair_byte_limit_uses_uncompressed_payloads(self):
        old = archive([("exact", "a"*60), ("split", "a"*61), ("large", ""), ("gone", "x")], ZIP_DEFLATED)
        new = archive([("exact", "b"*40), ("split", "b"*40), ("large", "b"*101)], ZIP_DEFLATED)
        report = compare(old, new, changed_members="*", unpaired_members="*", pair_byte_limit=100)
        self.assertEqual(report["pairByteLimit"], 100)
        self.assertEqual([row["sourceFit"] for row in report["changedMembers"]],
                         ["together", "separate", "oversize"])
        self.assertNotIn("sourceFit", report["removedMembers"][0])

    def test_member_digests_identify_payload_and_archive_side(self):
        old = archive([("x", "keep"), ("x", "old"), ("gone", "")], ZIP_DEFLATED)
        new = archive([("x", "keep"), ("x", "new"), ("added", "")], ZIP_STORED)
        report = compare(old, new, changed_members="*", unpaired_members="*", member_digests=True)
        self.assertEqual(report["changedMembers"], [{"member": "x", "occurrence": 2,
                         "beforeSha256": sha256(b"old").hexdigest(), "afterSha256": sha256(b"new").hexdigest()}])
        self.assertEqual(report["removedMembers"], [{"member": "gone", "occurrence": 1,
                         "beforeSha256": sha256(b"").hexdigest()}])
        self.assertEqual(report["addedMembers"], [{"member": "added", "occurrence": 1,
                         "afterSha256": sha256(b"").hexdigest()}])

    def test_changed_member_queue(self):
        rows = [("src/x.py", "a"), ("src/x.py", "b"), ("src/deep/y.py", "z"), ("src/U.PY", "u")]
        old = archive(rows + [("src/gone.py", "x")], ZIP_STORED)
        new = archive([rows[0], ("src/x.py", "c"), ("src/U.PY", "v"), ("src/deep/y.py", "p"),
                       ("src/new.py", "q")], ZIP_DEFLATED)
        self.assertEqual(compare(old, new, changed_members="src/*.py")["changedMembers"],
                         [{"member": "src/x.py", "occurrence": 2}, {"member": "src/deep/y.py", "occurrence": 1}])
        self.assertNotIn("changedMembers", compare(old, new))

    def test_unpaired_member_queue_preserves_occurrences_and_archive_order(self):
        old = archive([("x.py", "a"), ("z.py", "z"), ("x.py", "b"), ("keep", "")], ZIP_STORED)
        new = archive([("x.py", "a"), ("d/y.py", "b"), ("dir.py/", ""), ("UP.PY", "")], ZIP_STORED)
        report = compare(old, new, unpaired_members="*.py")
        self.assertEqual(report["addedMembers"], [{"member": "d/y.py", "occurrence": 1}])
        self.assertEqual(report["removedMembers"],
                         [{"member": "z.py", "occurrence": 1}, {"member": "x.py", "occurrence": 2}])
        self.assertNotIn("removedMembers", compare(old, new))

    def test_duplicate_occurrences_and_order_ignore_unpaired_members(self):
        old = archive([("x", "old"), ("obsolete", ""), ("y", ""), ("x", "same")], ZIP_STORED)
        new = archive([("added", ""), ("x", "new"), ("y", ""), ("x", "same")], ZIP_DEFLATED)
        report = compare(old, new)
        self.assertEqual(report["pairedByNameAndOccurrence"], 3)
        self.assertEqual((report["addedEntries"], report["removedEntries"]), (1, 1))
        self.assertEqual(report["changedPayloads"], 1)
        self.assertEqual(report["changedCompressionMethods"], 3)
        self.assertFalse(report["sharedOrderChanged"])
        moved = archive([("x", "old"), ("x", "same"), ("y", "")], ZIP_STORED)
        self.assertTrue(compare(old, moved)["sharedOrderChanged"])
        self.assertNotIn("orderExample", report)
        self.assertIsNone(compare(old, new, order_example=True)["orderExample"])
        self.assertEqual(compare(old, moved, order_example=True)["orderExample"], [
            {"member": "y", "occurrence": 1, "beforePosition": 3, "afterPosition": 3},
            {"member": "x", "occurrence": 2, "beforePosition": 4, "afterPosition": 2},
        ])

    def test_comments_are_compared_as_bytes_without_exposing_them(self):
        def make(global_comment, member_comment):
            data = BytesIO()
            with ZipFile(data, "w") as book:
                book.comment = global_comment
                info = ZipInfo("file")
                info.comment = member_comment
                book.writestr(info, b"same")
            return data

        base = make(b"", b"")
        for global_comment, member_comment in [(b"", b""), (b"private", b""), (b"", bytes([255]))]:
            report = compare(base, make(global_comment, member_comment))
            self.assertEqual(report["archiveCommentChanged"], bool(global_comment))
            self.assertEqual(report["changedMemberComments"], int(bool(member_comment)))
            self.assertEqual(report["changedPayloads"], 0)
            self.assertNotIn("private", str(report))

    def test_different_deflate_levels_preserve_method_and_payload(self):
        def deflated(level):
            data = BytesIO()
            with ZipFile(data, "w") as book:
                book.writestr(ZipInfo("a"), b"release artifact\n" * 500,
                              compress_type=ZIP_DEFLATED, compresslevel=level)
            return data

        low, high = deflated(1), deflated(9)
        report = compare(low, high)
        self.assertEqual(report["beforeSha256"], sha256(low.getvalue()).hexdigest())
        self.assertEqual(report["afterSha256"], sha256(high.getvalue()).hexdigest())
        self.assertNotEqual(report["beforeSha256"], report["afterSha256"])
        self.assertEqual(report["changedPayloads"], 0)
        self.assertEqual(report["changedCompressionMethods"], 0)
        self.assertEqual(report["changedCompressedSizes"], 1)
        self.assertEqual(report["changedPayloadsAtSameCompressedSize"], 0)
        same_size = compare(archive([("a", "aaa")], ZIP_STORED), archive([("a", "bbb")], ZIP_STORED))
        self.assertEqual(same_size["changedPayloadsAtSameCompressedSize"], 1)
        self.assertEqual(same_size["changedCompressedSizes"], 0)
        identical = compare(low, low)
        self.assertEqual(identical["beforeSha256"], identical["afterSha256"])

    def test_move_candidates_preserve_alternatives(self):
        old = archive([("keep", "abc"), ("keep", "abc"), ("empty", ""), ("dir/", "")], ZIP_STORED)
        new = archive([("keep", "changed"), ("a", "abc"), ("b", "abc"), ("typed", ""),
                       ("newdir/", ""), ("other", "xyz")], ZIP_DEFLATED)
        self.assertNotIn("moveCandidates", compare(old, new))
        groups = compare(old, new, move_candidates=True)["moveCandidates"]
        self.assertEqual(groups, [
            {"sha256": sha256(b"abc").hexdigest(), "bytes": 3,
             "removed": [{"member": "keep", "occurrence": 2}],
             "added": [{"member": "a", "occurrence": 1}, {"member": "b", "occurrence": 1}]},
            {"sha256": sha256(b"").hexdigest(), "bytes": 0,
             "removed": [{"member": "empty", "occurrence": 1}],
             "added": [{"member": "typed", "occurrence": 1}]},
        ])
        self.assertEqual(compare(old, old, move_candidates=True)["moveCandidates"], [])

    def test_duplicate_name_order_changes_which_payload_is_unpaired(self):
        old = [("d", "P"), ("d", "Q")]
        new = [("d", "Q"), ("e", "P")]
        forward = compare(archive(old, ZIP_STORED), archive(new, ZIP_STORED), move_candidates=True)
        self.assertEqual(forward["changedPayloads"], 1)
        self.assertEqual(forward["moveCandidates"], [])

        backward = compare(archive(reversed(old), ZIP_STORED), archive(reversed(new), ZIP_STORED),
                           move_candidates=True)
        self.assertEqual(backward["changedPayloads"], 0)
        self.assertEqual(backward["moveCandidates"], [
            {"sha256": sha256(b"P").hexdigest(), "bytes": 1,
             "removed": [{"member": "d", "occurrence": 2}],
             "added": [{"member": "e", "occurrence": 1}]}
        ])

    def test_bounded_same_size_evidence_preserves_occurrence_and_archive_order(self):
        old = archive([("z", "same"), ("z", "old"), ("a", "yes")], ZIP_STORED)
        new = archive([("a", "new"), ("z", "same"), ("z", "now")], ZIP_STORED)
        for limit in (0, 1, 2, 9):
            report = compare(old, new, same_size_examples=limit)
            rows = report["sameSizeExamples"]
            self.assertEqual([(r["member"], r["occurrence"]) for r in rows], [("z", 2), ("a", 1)][:limit])
            self.assertEqual(report["omittedSameSizeExamples"], 2 - len(rows))
            if rows:
                self.assertEqual(rows[0]["compressedBytes"], 3)
                self.assertEqual(rows[0]["beforeSha256"], sha256(b"old").hexdigest())
                self.assertEqual(rows[0]["afterSha256"], sha256(b"now").hexdigest())
