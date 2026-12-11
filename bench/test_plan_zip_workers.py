import hashlib
import io
import subprocess
import sys
import tempfile
from pathlib import Path
import runpy
import unittest
import warnings
from zipfile import ZipFile, ZipInfo

plan = runpy.run_path(str(Path(__file__).with_name("plan-zip-workers.py")))["plan"]


class ZipWorkerPlanTest(unittest.TestCase):
    def test_changed_members_compare_bytes_even_when_crc_matches(self):
        with ZipFile(io.BytesIO(), "w") as old, ZipFile(io.BytesIO(), "w") as new:
            old.writestr("same", "unchanged")
            new.writestr("same", "unchanged")
            old.writestr("removed", "gone")
            new.writestr("added", "")
            old.writestr("collision", "plumless")
            new.writestr("collision", "buckeroo")
            self.assertEqual(old.getinfo("collision").CRC, new.getinfo("collision").CRC)
            report = plan(new, "*", 2, previous=old)
            self.assertEqual(report["memberCount"], 2)
            self.assertEqual(report["assignments"], [
                {"worker": 1, "bytes": 8, "members": ["collision"]},
                {"worker": 2, "bytes": 0, "members": ["added"]}])
            self.assertEqual(plan(new, "same", 2, previous=old)["assignments"], [])

    def test_exact_member_selection(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            for name in ["[a].py", "a.py", "b.py"]:
                archive.writestr(name, name)
            result = plan(archive, "*", 2, member_names=["b.py", "[a].py"])
            self.assertEqual([a["members"] for a in result["assignments"]], [["[a].py"], ["b.py"]])
            self.assertEqual(plan(archive, "*", 2, member_names=[])["memberCount"], 0)
            for invalid in [["absent"], ["a.py", "a.py"], ["a.py", 1], "a.py"]:
                with self.assertRaises(ValueError):
                    plan(archive, "*", 2, member_names=invalid)

    def test_completed_names_leave_gaps_in_original_queue(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            for name in "abcdefgh":
                archive.writestr(name, "x")
            report = plan(archive, "*", 2, unavailable_worker=1, completed_names=["g", "c"])
            self.assertEqual(report["memberCount"], 6)
            self.assertEqual(report["totalBytes"], 6)
            self.assertEqual(report["assignments"][0]["members"], list("bdfhae"))
            for invalid in [["c", "c"], ["b"], ["absent"], "g"]:
                with self.assertRaises(ValueError):
                    plan(archive, "*", 2, unavailable_worker=1, completed_names=invalid)

    def test_glob_sizes_and_ties(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            for name, size in [("d.html", 1), ("b.html", 3), ("doc/a.html", 5),
                               ("c.html", 2), ("empty.html", 0), ("x.HTML", 8),
                               ("ignored/", 0)]:
                archive.writestr(name, bytes(size))
            result = plan(archive, "*.html", 2)
            self.assertEqual(result, {"memberCount": 5, "totalBytes": 11, "assignments": [
                {"worker": 1, "bytes": 6, "members": ["doc/a.html", "d.html"]},
                {"worker": 2, "bytes": 5, "members": ["b.html", "c.html", "empty.html"]}]})
            self.assertEqual(plan(archive, "absent", 20)["assignments"], [])
            self.assertEqual(len(plan(archive, "empty.html", 20)["assignments"]), 1)

    def test_lookup_preserves_full_plan_including_idle_workers(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            for i, size in enumerate((4, 4, 2, 1, 0, 0)):
                archive.writestr(str(i), bytes(size))
            for workers, glob in ((3, "*"), (9, "*"), (2, "absent"), (2, "[45]")):
                full = plan(archive, glob, workers)["assignments"]
                by_worker = {row["worker"]: row for row in full}
                for worker in range(1, workers + 1):
                    empty = {"worker": worker, "bytes": 0, "members": []}
                    self.assertEqual(plan(archive, glob, workers, worker),
                                     by_worker.get(worker, empty))

    def test_outage_preserves_survivors_and_uses_idle_workers(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            sizes = dict(zip("abcdef", [9, 8, 6, 4, 2, 0]))
            for name, size in sizes.items():
                archive.writestr(name, bytes(size))
            for workers in (2, 3, 9):
                original = plan(archive, "*", workers)["assignments"]
                for absent in range(1, workers + 1):
                    expected = {n: [] for n in range(1, workers + 1) if n != absent}
                    displaced = []
                    for row in original:
                        if row["worker"] == absent:
                            displaced = row["members"]
                        else:
                            expected[row["worker"]] = row["members"].copy()
                    for name in displaced:
                        owner = min(expected, key=lambda n: (sum(sizes[p] for p in expected[n]), n))
                        expected[owner].append(name)
                    rows = [{"worker": n, "bytes": sum(sizes[p] for p in names), "members": names}
                            for n, names in expected.items() if names]
                    result = plan(archive, "*", workers, unavailable_worker=absent)
                    self.assertEqual(result["assignments"], rows)
                    for n in range(1, workers + 1):
                        empty = {"worker": n, "bytes": 0, "members": []}
                        self.assertEqual(plan(archive, "*", workers, n, absent),
                                         next((row for row in rows if row["worker"] == n), empty))

    def test_completed_prefix_uses_original_order_and_remaining_totals(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            for name, size in [("a", 5), ("b", 4), ("c", 3), ("d", 2), ("e", 0)]:
                archive.writestr(name, bytes(size))
            # Original owner 1 has a, d, e in that order.
            for count, pending, remaining in [(0, ["a", "d", "e"], 14),
                                              (1, ["d", "e"], 9),
                                              (2, ["e"], 7), (3, [], 7)]:
                result = plan(archive, "*", 2, unavailable_worker=1, completed_prefix=count)
                row = {"worker": 2, "bytes": remaining, "members": ["b", "c"] + pending}
                self.assertEqual(result, {"totalBytes": remaining, "memberCount": 5 - count,
                                          "assignments": [row]})
                self.assertEqual(plan(archive, "*", 2, 2, 1, count), row)
            for count in (-1, 4):
                with self.assertRaisesRegex(ValueError, "between 0 and 3"):
                    plan(archive, "*", 2, unavailable_worker=1, completed_prefix=count)

    def test_snapshot_pin_distinguishes_equal_size_edits(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, "manual.zip")
            cmd = [sys.executable, str(Path(__file__).with_name("plan-zip-workers.py")),
                   str(path), "--workers", "2", "--worker", "1"]
            with ZipFile(path, "w") as archive:
                archive.writestr("page.html", "old")
            pin = hashlib.sha256(path.read_bytes()).hexdigest().upper()
            baseline = subprocess.check_output(cmd)
            self.assertEqual(subprocess.check_output(cmd + ["--expect-archive-sha256", pin]),
                             baseline)
            with ZipFile(path, "w") as archive:
                archive.writestr("page.html", "new")
            self.assertEqual(subprocess.check_output(cmd), baseline)
            for expected, error in ((pin, b"SHA-256 differs"), ("xyz", b"64-digit")):
                result = subprocess.run(cmd + ["--expect-archive-sha256", expected],
                                        capture_output=True)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")
                self.assertIn(error, result.stderr)

    def test_pin_both_release_archives(self):
        with tempfile.TemporaryDirectory() as tmp:
            old, new = [Path(tmp) / name for name in ("old.zip", "new.zip")]
            for path, content in [(old, "old"), (new, "new")]:
                with ZipFile(path, "w") as archive:
                    archive.writestr("source.py", content)
            cmd = [sys.executable, str(Path(__file__).with_name("plan-zip-workers.py")),
                   str(new), "--workers", "2", "--expect-archive-sha256",
                   hashlib.sha256(new.read_bytes()).hexdigest()]
            pin = hashlib.sha256(old.read_bytes()).hexdigest().upper()
            delta = cmd + ["--changed-since", str(old)]
            self.assertEqual(subprocess.check_output(delta + ["--expect-previous-sha256", pin]),
                             subprocess.check_output(delta))
            for args, status, diagnostic in [(cmd, 2, b"requires --changed-since"),
                                             (delta + ["--worker", "1"], 1, b"Previous archive SHA-256 differs")]:
                result = subprocess.run(args + ["--expect-previous-sha256", "0"*64], capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (status, b""))
                self.assertIn(diagnostic, result.stderr)

    def test_execute_only_change_needs_comparable_unix_modes(self):
        with ZipFile(io.BytesIO(), "w") as old, ZipFile(io.BytesIO(), "w") as new:
            for name, start, end, target_system in [
                    ("gain", 0o644, 0o744, 3), ("lose", 0o751, 0o750, 3),
                    ("write", 0o644, 0o664, 3), ("unknown", 0o644, 0o755, 0)]:
                for archive, mode, system in [(old, start, 3), (new, end, target_system)]:
                    info = ZipInfo(name)
                    info.external_attr = mode << 16
                    info.create_system = system
                    archive.writestr(info, b"x")
            self.assertEqual(plan(new, "*", 1, previous=old)["memberCount"], 0)
            report = plan(new, "*", 1, previous=old, include_execute_changes=True)
            self.assertEqual(report["assignments"][0]["members"], ["gain", "lose"])
            with self.assertRaisesRegex(ValueError, "requires --changed-since"):
                plan(new, "*", 1, include_execute_changes=True)

    def test_pair_literal_directories_and_keep_target_names(self):
        with ZipFile(io.BytesIO(), "w") as old, ZipFile(io.BytesIO(), "w") as new:
            for z, root, text in [(old, "pkg[1]", "first"), (new, "pkg[2]", "second")]:
                z.writestr(root + "/sub/same.py", "equal")
                z.writestr(root + "/sub/edit.py", text)
                z.writestr(root + "-outside/other.py", text)
            new.writestr("pkg[2]/sub/new.py", "")
            opts = dict(previous=old, compare_roots=["pkg[1]/", "pkg[2]"])
            report = plan(new, "*.py", 2, **opts)
            self.assertEqual([j["members"] for j in report["assignments"]],
                             [["pkg[2]/sub/edit.py"], ["pkg[2]/sub/new.py"]])
            self.assertEqual(plan(new, "pkg?2?/sub/edit.py", 2, worker=1, **opts)["bytes"], 6)
            for roots in (["absent", "pkg[2]"], ["pkg[1]", "absent"]):
                with self.assertRaisesRegex(ValueError, "directory not found"):
                    plan(new, "*", 2, previous=old, compare_roots=roots)

    def test_ambiguous_member(self):
        with ZipFile(io.BytesIO(), "w") as archive, warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            archive.writestr("dup", "a")
            archive.writestr("dup", "b")
            with self.assertRaisesRegex(ValueError, "duplicate selected member: dup"):
                plan(archive, "*", 2)
