from itertools import combinations_with_replacement
from pathlib import Path
import hashlib
import runpy
import subprocess
import sys
import tempfile
import unittest

plan = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))["plan"]


class SharedImageTests(unittest.TestCase):
    def test_pinned_roster_rejects_reassigned_image(self):
        script = Path(__file__).with_name("plan-shared-images.py")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "roster.json")
            data = b'\xef\xbb\xbf[["p","q",["a.png"]]]\r\n'
            path.write_bytes(data)
            cmd = [sys.executable, script, path]
            pinned = cmd + ["--expect-roster-sha256", hashlib.sha256(data).hexdigest().upper()]
            original = subprocess.check_output(cmd)
            self.assertEqual(subprocess.check_output(pinned), original)
            path.write_bytes(data.replace(b"a.png", b"b.png"))
            self.assertIn(b"b.png", subprocess.check_output(cmd))
            rejected = subprocess.run(pinned, capture_output=True)
            self.assertEqual((rejected.returncode, rejected.stdout), (1, b""))
            self.assertIn(b"Visual roster SHA-256 differs", rejected.stderr)

    def test_audit_worker_preserves_exact_sample(self):
        select = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))["audit_ids"]
        report = {"selectedIds": ["a", "b"], "assignments": [
            {"worker": 1, "ids": ["a"]}, {"worker": 2, "ids": ["b", "a"]}]}
        ids = select(report, 1)
        rows = [["p", "a", ["x", "y"]], ["p", "b", ["x"]]]
        self.assertEqual(plan(rows, 1, selected_ids=ids), plan(rows[:1], 1))
        with self.assertRaisesRegex(ValueError, "multiple papers"):
            plan(rows + [["second", "a", ["z"]]], 1, selected_ids=ids)
        with self.assertRaisesRegex(ValueError, "Unknown audit"):
            plan(rows, 1, selected_ids={"z"})
        with self.assertRaisesRegex(ValueError, "No saved"):
            select(report, 3)
        report["selectedIds"].pop()
        with self.assertRaisesRegex(ValueError, "differ"):
            select(report, 1)

    def test_compare_reviewers_uses_original_strings_and_flags_missing_answers(self):
        rows = [["p", q, [q]] for q in "abcde"]
        left = [["p", "a", "3%"], ["p", "b", "OK"], ["p", "c", "yes"]]
        right = [["p", "d", "yes"], ["p", "b", "OK"], ["p", "a", "3"]]
        expected = plan(rows, 2, disputes=[["p", q] for q in "acde"])
        self.assertEqual(plan(rows, 2, replies=[left, right]), expected)
        self.assertEqual(plan(rows, 2, replies=[right, left]), expected)
        for invalid in (left + left, [["p", "z", "ok"]], [["p", "a", " "]], None):
            with self.assertRaises(ValueError):
                plan(rows, 2, replies=[invalid, right])

    def test_accepted_figures_filter_after_dispute_expansion(self):
        rows = [["p", "bridge", ["x", "y"]], ["p", "peer", ["x"]], ["other", "peer", ["x"]]]
        accepted = [["p", "bridge", "x"], ["other", "peer", "x"]]
        packets = plan(rows, 2, disputes=[["p", "bridge"]], accepted_figures=accepted * 2)
        self.assertEqual(packets, plan([["p", "bridge", ["y"]], ["p", "peer", ["x"]]], 2))
        for invalid in [{}, [["p", "bridge"]], [["other", "peer", "y"]]]:
            with self.assertRaises(ValueError):
                plan(rows, 1, disputes=[], accepted_figures=invalid)

    def test_completed_disputes_exclude_reviewed_questions_across_shared_images(self):
        rows = [["p", "a", ["x"]], ["p", "bridge", ["x", "y"]], ["p", "b", ["y"]],
                ["other", "b", ["y"]]]
        previous = [["p", "a"]]
        current = [["p", "b"], ["other", "b"]]
        expected = plan([rows[2], rows[3]], 1)
        self.assertEqual(plan(rows, 1, disputes=current, completed_disputes=previous), expected)
        self.assertEqual(plan(rows, 1, disputes=current + previous, completed_disputes=previous), expected)
        self.assertEqual(plan(rows, 1, disputes=previous, completed_disputes=previous), [])
        with self.assertRaisesRegex(ValueError, "Unknown disputed question"):
            plan(rows, 1, disputes=current, completed_disputes=[["p", "missing"]])

    def test_disputes_expand_one_image_hop_within_the_paper(self):
        rows = [["p", "a", ["x"]], ["p", "b", ["x", "y"]], ["p", "c", ["y"]],
                ["other", "a", ["x"]]]
        packets = plan(rows, 1, 1, disputes=[["p", "a"], ["p", "a"]])
        actual = [(part["paper"], q, part["images"][slot]) for part in packets
                  for q, slots in part["questions"] for slot in slots]
        self.assertCountEqual(actual, [("p", "a", "x"), ("p", "b", "x"), ("p", "b", "y")])
        self.assertEqual(plan(rows, 1, disputes=[]), [])
        with self.assertRaisesRegex(ValueError, "Unknown disputed question"):
            plan(rows, 1, disputes=[["other", "b"]])

    def test_minimum_attachments_keeps_paper_local_question_slots(self):
        rows = [[p, f"{image}/{i}", [image, image]] for p in ("a", "b")
                for image, count in zip("xyz", (9, 3, 2)) for i in range(count)]
        for cap in (1, 3, 5, None):
            packets = plan(rows, 2, cap, minimize_attachments=True)
            expected = sum((n + (cap or 14) - 1) // (cap or 14) for n in (9, 3, 2))
            self.assertEqual(sum(len(p["images"]) for p in packets), 2 * expected)
            restored = []
            for p in packets:
                self.assertLessEqual(len(p["images"]), 2)
                self.assertLessEqual(len(p["questions"]), cap or 14)
                restored.extend((p["paper"], q, p["images"][slot]) for q, (slot,) in p["questions"])
            self.assertCountEqual(restored, [(p, q, images[0]) for p, q, images in rows])
        with self.assertRaisesRegex(ValueError, "one distinct image"):
            plan([["p", "q", ["a", "b"]]], 2, 5, minimize_attachments=True)

    def test_provider_outage_keeps_every_question_image_pair(self):
        planner = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))["provider_loss_plan"]
        rows = [[paper, str(i), ["x", "y"]] for paper in ("one", "two") for i in range(7)]
        expected = {(paper, q, image) for paper, q, images in rows for image in images}
        for providers in (["A", "B", "A", "A"], ["A", "B", "A", "C"]):
            packets = planner(rows, 3, providers)
            for failed in set(providers):
                surviving = set()
                for packet in packets:
                    self.assertEqual(packet["provider"], providers[packet["worker"] - 1])
                    if packet["provider"] != failed:
                        surviving.update((packet["paper"], q, packet["images"][0])
                                         for q, _ in packet["questions"])
                self.assertEqual(surviving, expected)
        for invalid in ([], ["A", "A"], ["A", ""], ["A", " A"]):
            with self.assertRaises(ValueError):
                planner(rows, 3, invalid)

    def test_replicas_survive_each_worker_outage_at_the_dispatch_lower_bound(self):
        planner = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))["single_loss_plan"]
        for n in range(1, 18):
            rows = [["p", str(i), ["a", "b"]] for i in range(n)]
            for cap in range(1, 8):
                for workers in (2, 3, 4, 5, 8):
                    packets = planner(rows, cap, 0, workers)
                    per_image = (2*((n+cap-1)//cap) if workers == 2
                                 else max(2, (2*n+cap-1)//cap))
                    self.assertEqual(len(packets), 2*per_image)
                    locations = {}
                    for packet in packets:
                        self.assertIn(packet["worker"], range(1, workers+1))
                        self.assertLessEqual(len(packet["questions"]), cap)
                        for q, _ in packet["questions"]:
                            key = (q, packet["images"][0])
                            locations.setdefault(key, []).append(packet["worker"])
                    self.assertEqual(set(locations), {(str(i), f) for i in range(n) for f in ("a","b")})
                    self.assertTrue(all(len(v) == len(set(v)) == 2 for v in locations.values()))

    def test_loss_plan_matches_exhaustive_subsets(self):
        planner = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))["single_loss_plan"]
        for n in range(1, 5):
            rows = [["p", str(i), ["chart"]] for i in range(n)]
            for cap in range(1, n+1):
                allowed = [m for m in range(1, 1 << n) if m.bit_count() <= cap]
                for loss in range(n+1):
                    packets = planner(rows, cap, loss)
                    masks = []
                    for i, packet in enumerate(packets, 1):
                        self.assertEqual(packet["dispatch"], i)
                        ids = [int(q) for q, slots in packet["questions"]]
                        self.assertEqual(len(ids), len(set(ids)))
                        masks.append(sum(1 << q for q in ids))
                    def valid(choice):
                        if not set(choice) <= set(allowed):
                            return False
                        for omit in range(-1, len(choice)):
                            seen = 0
                            for j, mask in enumerate(choice):
                                if j != omit:
                                    seen |= mask
                            if n-seen.bit_count() > (0 if omit == -1 else loss):
                                return False
                        return True
                    self.assertTrue(valid(masks))
                    for k in range(1, len(masks)+1):
                        costs = [sum(m.bit_count() for m in choice)
                                 for choice in combinations_with_replacement(allowed, k) if valid(choice)]
                        if costs:
                            self.assertEqual((k, min(costs)), (len(masks), sum(m.bit_count() for m in masks)))
                            break

    def test_shared_and_split(self):
        rows = [["A", "one", ["b", "b"]], ["A", "two", ["a", "b", "c"]], ["B", "one", ["b"]]]
        self.assertEqual(plan(rows, 2), [
            {"paper": "A", "images": ["a", "b"], "questions": [["one", [1]], ["two", [0, 1]]]},
            {"paper": "A", "images": ["c"], "questions": [["two", [0]]]},
            {"paper": "B", "images": ["b"], "questions": [["one", [0]]]},
        ])

    def test_question_cap_prunes_and_remaps_image_slots(self):
        rows = [["p", "a", ["y", "x"]], ["p", "b", ["x"]], ["p", "c", ["z", "x"]]]
        self.assertEqual(plan(rows, 3, 2), [
            {"paper": "p", "images": ["y", "x"], "questions": [["a", [0, 1]], ["b", [1]]]},
            {"paper": "p", "images": ["x", "z"], "questions": [["c", [1, 0]]]},
        ])
        self.assertEqual(plan(rows, 3, 3), plan(rows, 3))
        with self.assertRaises(ValueError):
            plan(rows, 3, 0)

    def test_bad_or_empty_roster(self):
        self.assertEqual(plan([], 3), [])
        row = ["A", "q", ["x"]]
        for rows, limit in [([row, row], 3), ([["A", "q", []]], 3), ([row], 0), ({}, 1)]:
            with self.assertRaises(ValueError):
                plan(rows, limit)

    def test_digest_lookup_cli(self):
        import hashlib
        import json
        import subprocess
        import sys
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "roster.json"
            command = [sys.executable, str(Path(__file__).with_name("plan-shared-images.py")), str(path)]
            rows = [["A", "q1", ["\u00e9"]], ["B", "q1", ["x"]]]
            path.write_text(json.dumps(rows), encoding="utf-8")
            packets = json.loads(subprocess.check_output(command))
            first, second = json.loads(subprocess.check_output(command + ["--list-packet-digests"]))
            body = subprocess.check_output(command + ["--packet-sha256", first.upper()])
            self.assertEqual(hashlib.sha256(body).hexdigest(), first)
            self.assertEqual(json.loads(body), packets[0])
            for replacement in [["A", "new", ["\u00e9"]], ["A", "q1", ["other"]]]:
                path.write_text(json.dumps([replacement, rows[1]]), encoding="utf-8")
                result = subprocess.run(command + ["--packet-sha256", first], capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (1, b""))
                self.assertEqual(json.loads(subprocess.check_output(command + ["--packet-sha256", second])), packets[1])

    def test_changed_assignments_and_paper_local_images(self):
        compare = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))["changes"]
        old = plan([["a", "first", ["x"]], ["b", "unchanged", ["z"]]], 2)
        current = plan([["b", "unchanged", ["z"]], ["a", "second", ["x"]], ["c", "q", ["x"]]], 2)
        self.assertEqual([(p["paper"], p["newImages"]) for p in compare(old, current)],
                         [("a", []), ("c", ["x"])])
        self.assertEqual(compare(old, old), [])
        self.assertEqual(compare(old, []), [])

    def test_changed_since_previous_limit_cli(self):
        import json
        import subprocess
        import sys
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "r.json"
            path.write_text(json.dumps([["p", "q", ["a", "b", "c"]]]), encoding="utf-8")
            cmd = [sys.executable, str(Path(__file__).with_name("plan-shared-images.py")), str(path)]
            diff = cmd + ["--changed-since", str(path)]
            self.assertEqual(json.loads(subprocess.check_output(diff)), [])
            item, = json.loads(subprocess.check_output(diff + ["--previous-max-images", "2"]))
            digest, = json.loads(subprocess.check_output(cmd + ["--list-packet-digests"]))
            self.assertEqual(item, {"paper": "p", "sha256": digest, "newImages": []})
            for args in [diff + ["--previous-max-images", "0"], cmd + ["--previous-max-images", "2"]]:
                result = subprocess.run(args, capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b"")

    def test_pending_after_cli(self):
        import json
        import subprocess
        import sys
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            roster, done = (Path(tmp) / name for name in ("roster.json", "done.json"))
            roster.write_text(json.dumps([["a", "q", ["x"]], ["b", "q", ["y"]]]), encoding="utf-8")
            cmd = [sys.executable, str(Path(__file__).with_name("plan-shared-images.py")), str(roster)]
            digests = json.loads(subprocess.check_output(cmd + ["--list-packet-digests"]))
            for entries, expected in [([], digests), (digests, []),
                                      ([digests[1].upper(), "0"*64, digests[1]], digests[:1])]:
                done.write_text(json.dumps(entries), encoding="utf-8")
                self.assertEqual(json.loads(subprocess.check_output(cmd + ["--pending-after", str(done)])), expected)
            for invalid in [None, {}, ["0"*63], [True]]:
                done.write_text(json.dumps(invalid), encoding="utf-8")
                result = subprocess.run(cmd + ["--pending-after", str(done)], capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (1, b""))

    def test_resume_dispute_queue_by_packet_digest(self):
        import hashlib
        import json
        import subprocess
        import sys
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            roster, disputes, done = (Path(tmp) / name for name in ("roster", "disputes", "done"))
            roster.write_text(json.dumps([["p", "a", ["x"]], ["p", "b", ["x", "y"]], ["p", "c", ["z"]]]))
            disputes.write_text('[["p","a"]]')
            cmd = [sys.executable, str(Path(__file__).with_name("plan-shared-images.py")), str(roster),
                   "--max-images", "1", "--review-disputes", str(disputes)]
            packets = json.loads(subprocess.check_output(cmd))
            self.assertEqual([packet["images"] for packet in packets], [["x"], ["y"]])
            digests = json.loads(subprocess.check_output(cmd + ["--list-packet-digests"]))
            self.assertEqual(len(digests), 2)
            for packet, digest in zip(packets, digests):
                body = subprocess.check_output(cmd + ["--packet-sha256", digest])
                self.assertEqual(hashlib.sha256(body).hexdigest(), digest)
                self.assertEqual(json.loads(body), packet)
            done.write_text(json.dumps(digests[:1]))
            self.assertEqual(json.loads(subprocess.check_output(cmd + ["--pending-after", str(done)])), digests[1:])
            for flags in [["--changed-since", str(roster)], ["--max-lost-questions", "0"]]:
                result = subprocess.run(cmd + flags, capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (2, b""))

    def test_priority_recalculates_and_keeps_stable_ties(self):
        import hashlib
        module = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))
        packets = [{"paper": "p", "images": [str(i)], "questions": [[q, [0]] for q in keys]}
                   for i, keys in enumerate([["a"], ["x", "y", "b", "c"], ["b", "c"]])]
        ids = [hashlib.sha256(module["packet_body"](p)).hexdigest() for p in packets]
        order = module["pending_order"]
        self.assertEqual(order(packets, set(), True), [ids[1], ids[2], ids[0]])
        self.assertEqual(order(packets, {ids[1]}, True), [ids[2], ids[0]])
        self.assertEqual(order(packets, {ids[1], ids[2]}, True), ids[:1])
        self.assertEqual(order(packets, set(), False), ids)

    def test_image_budget_skips_oversize_and_prioritizes_by_cost(self):
        import hashlib
        module = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))
        packets = plan([["A", "big", ["x", "y", "z"]], ["B", "small", ["x"]]], 3)
        ids = [hashlib.sha256(module["packet_body"](p)).hexdigest() for p in packets]
        order = module["pending_order"]
        self.assertEqual(order(packets, set(), False, 0), [])
        self.assertEqual(order(packets, set(), False, 3), [ids[1]])
        self.assertEqual(order(packets, set(), False, 4), ids[::-1])
        self.assertEqual(order(packets, {ids[1]}, False, 3), ids[:1])

    def test_exact_budget_can_choose_complementary_packets(self):
        module = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))
        packets = plan([["one", "easy", ["a"]]] +
                       [["two", q, ["x", "y"]] for q in ("b", "c", "d")], 1)
        order = module["pending_order"]
        ids = order(packets, set(), False)
        self.assertEqual(order(packets, set(), False, 2), ids[:2])
        self.assertEqual(order(packets, set(), False, 2, exact=True), ids[1:])
        self.assertEqual(order(packets, set(), False, 0, exact=True), [])

    def test_optimal_queue_independent_questions_in_one_paper(self):
        module = runpy.run_path(str(Path(__file__).with_name("plan-shared-images.py")))
        questions = [[("p", str(i))] for i in range(40)]
        # A shared question connects the first and last packets across the independent groups.
        questions[0].append(("p", "both"))
        questions[-1].append(("p", "both"))
        needed = {("p", str(i)): {i} for i in range(40)}
        needed["p", "both"] = {0, 39}
        result = module["optimal_queue"](questions, [1]*40, needed, 20)
        self.assertEqual(result, sorted(set(result)))
        self.assertEqual(len(result), 20)
        self.assertTrue({0, 39} <= set(result))
