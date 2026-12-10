"""Regression cases for ordered worker-session boundaries."""
import runpy
import tempfile
import unittest
from pathlib import Path

module = runpy.run_path(str(Path(__file__).with_name("size-csv-lookup-cache.py")))
size_cache = module["size_cache"]
measure_byte_cache = module["measure_byte_cache"]


class SessionSizingTests(unittest.TestCase):
    def test_partial_handoff_preserves_recency_and_counts_only_reused_entries(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.csv"
            path.write_text("s,k\n1,a\n1,b\n1,a\n2,\n3,c\n3,d\n3,a\n3,a\n", encoding="utf-8")
            def replay(n):
                return module["measure_handoffs"](path, ["k"], 2, "s", n)
            self.assertEqual((replay(0)["lookups"], replay(1)["transferredEntries"]), (5, 2))
            self.assertEqual(replay(1)["reusedTransferredEntries"], 0)
            path.write_text("s,k\n1,a\n1,b\n1,a\n2,a\n2,a\n", encoding="utf-8")
            self.assertEqual((replay(1)["lookups"], replay(1)["reusedTransferredEntries"]), (2, 1))
            with self.assertRaises(ValueError):
                replay(3)

    def test_incomplete_row_between_two_equal_session_labels_resets_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.csv"
            path.write_text("worker,key\nA,x\nB,\nA,x\nA,x\n", encoding="utf-8")
            cold = size_cache(path, ["key"], 2, reset_on="worker")
            self.assertEqual((cold["sessions"], cold["incompleteRows"], cold["minimumPossibleLookups"]),
                             (3, 1, 2))
            self.assertEqual((cold["minimumSlots"], cold["lookups"], cold["lookupsWithOneFewerSlot"]),
                             (1, 2, 3))
            self.assertIsNone(size_cache(path, ["key"], 1, reset_on="worker")["minimumSlots"])
            self.assertEqual(size_cache(path, ["key"], 1)["minimumSlots"], 1)

    def test_private_hits_do_not_refresh_shared_lru_and_blank_rows_reset_both_tiers(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.csv"
            path.write_text("owner,key,month\nA,x,1\nB,y,1\nA,x,1\nC,z,1\nD,x,1\n,,2\nA,x,1\n", encoding="utf-8")
            report = module["measure_tiers"](path, ["key"], "owner", 1, 2, "month")
            self.assertEqual((report["requests"], report["incompleteRows"], report["sessions"]), (6, 1, 3))
            self.assertEqual((report["privateHits"], report["forwarded"], report["sharedHits"], report["lookups"]),
                             (1, 5, 0, 5))
            uncached = module["measure_tiers"](path, ["key"], "owner", 0, 0)
            self.assertEqual(uncached["lookups"], 6)

    def test_worker_breakdown_attributes_shared_hits_and_combines_sessions(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.csv"
            path.write_text("owner,key,m\nA,x,1\nB,x,1\nB,x,1\nB,,2\nA,x,2\n", encoding="utf-8")
            args = (path, ["key"], "owner", 1, 1, "m")
            report = module["measure_tiers"](*args, by_worker=True)
            detail = report.pop("byWorker")
            self.assertEqual(report, module["measure_tiers"](*args))
            self.assertEqual(detail["A"], dict(requests=2, forwarded=2, privateHits=0, sharedHits=0, lookups=2))
            self.assertEqual(detail["B"], dict(requests=2, forwarded=1, privateHits=1, sharedHits=1, lookups=0))

    def test_byte_cache_bypasses_without_eviction_and_resets_sizes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.csv"
            path.write_text("w,k,n\nA,x,4\nA,big,5\nA,x,4\nA,y,2\nA,x,4\nB,,\nA,x,3\n", encoding="utf-8")
            report = measure_byte_cache(path, ["k"], 4, "n", "w")
            self.assertEqual(report, {"capacityBytes": 4, "requests": 6, "incompleteRows": 1,
                                      "sessions": 3, "lookups": 5, "hits": 1,
                                      "fetchedBytes": 18, "oversizeBypasses": 1})
            with self.assertRaisesRegex(ValueError, "conflicting"):
                measure_byte_cache(path, ["k"], 4, "n")
            path.write_text("k,n\nz,0\nz,0\n", encoding="utf-8")
            self.assertEqual(measure_byte_cache(path, ["k"], 0, "n")["hits"], 1)
            path.write_text("k,n\nz,-1\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "nonnegative bytes"):
                measure_byte_cache(path, ["k"], 4, "n")

    def test_admitting_a_previously_oversized_value_can_increase_misses(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.csv"
            path.write_text("key,bytes\na,2\nb,3\na,2\n", encoding="utf-8")
            small = measure_byte_cache(path, ["key"], 2, "bytes")
            larger = measure_byte_cache(path, ["key"], 3, "bytes")
            self.assertEqual((small["lookups"], small["fetchedBytes"]), (2, 5))
            self.assertEqual((larger["lookups"], larger["fetchedBytes"]), (3, 7))

    def test_fixed_admission_ceiling(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.csv"
            path.write_text("key,bytes\na,2\nb,3\na,2\nb,3\nz,0\nz,0\n", encoding="utf-8")
            for capacity in (2, 3, 5):
                report = measure_byte_cache(path, ["key"], capacity, "bytes", max_entry_bytes=2)
                self.assertEqual((report["hits"], report["fetchedBytes"], report["oversizeBypasses"]),
                                 (2, 8, 2))
            zero = measure_byte_cache(path, ["key"], 5, "bytes", max_entry_bytes=0)
            self.assertEqual((zero["hits"], zero["oversizeBypasses"], zero["maxEntryBytes"]), (1, 4, 0))
            with self.assertRaisesRegex(ValueError, "nonnegative"):
                measure_byte_cache(path, ["key"], 5, "bytes", max_entry_bytes=-1)

    def test_fixed_slots_distinguish_first_and_repeat_misses(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.csv"
            path.write_text("worker,key\nA,x\nA,y\nA,x\nB,\nA,x\n", encoding="utf-8")
            for capacity, expected in [(0, (4, 0, 1)), (1, (4, 0, 1)), (2, (3, 1, 0))]:
                report = size_cache(path, ["key"], reset_on="worker", slots=capacity)
                self.assertEqual((report["lookups"], report["hits"], report["repeatLookups"]), expected)
            self.assertEqual(size_cache(path, ["key"], slots=2)["lookups"], 2)
            with self.assertRaises(ValueError):
                size_cache(path, ["key"], slots=-1)
            with self.assertRaises(ValueError):
                size_cache(path, ["key"], budget=1, slots=1)

    def test_session_hit_target_uses_each_nonempty_session(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.csv"
            path.write_text("worker,key\n" + "A,x\n" * 8 + "B,\nC,x\nC,y\nC,x\nC,y\n", encoding="utf-8")
            def slots(percent):
                return size_cache(path, ["key"], reset_on="worker", session_hit_percent=percent)["minimumSlots"]
            self.assertEqual(slots(0), 0)
            self.assertEqual(slots(50), 2)
            self.assertIsNone(slots(51))
            self.assertEqual(size_cache(path, ["key"], 6, reset_on="worker")["minimumSlots"], 1)
            path.write_text("worker,key\nA,\n", encoding="utf-8")
            self.assertEqual(slots(100), 0)

    def test_empty_trace_and_session_column_in_composite_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.csv"
            path.write_text("worker,key\n", encoding="utf-8")
            self.assertEqual(size_cache(path, ["key"], 0, reset_on="worker")["sessions"], 0)
            path.write_text("worker,key\nA,x\nB,x\nA,x\n", encoding="utf-8")
            report = size_cache(path, ["worker", "key"], 3, reset_on="worker")
            self.assertEqual((report["sessions"], report["distinctKeys"], report["minimumSlots"]), (3, 2, 0))
