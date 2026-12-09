import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
import warnings
from io import BytesIO
from pathlib import Path
from runpy import run_path
from zipfile import ZipFile


class WhitespaceQueueTests(unittest.TestCase):
    def test_queue_contains_added_and_changed_current_paths(self):
        script = Path(__file__).with_name("plan-zip-whitespace-audit.py")
        with tempfile.TemporaryDirectory() as tmp:
            before, after = Path(tmp, "a.zip"), Path(tmp, "b.zip")
            with ZipFile(before, "w") as archive:
                archive.writestr("pkg/endings.py", b"x \r\ny\r\n")
                archive.writestr("pkg/fixed.py", b"x \n")
                archive.writestr("pkg/moved.py", b"x \n")
                archive.writestr("pkg/deleted.py", b"gone")
            with ZipFile(after, "w") as archive:
                archive.writestr("pkg/endings.py", b"x \ny\n")
                archive.writestr("pkg/fixed.py", b"x\n")
                archive.writestr("pkg/moved.py", b"\nx \n")
                archive.writestr("pkg/empty.py", b"")
                archive.writestr("unrelated.py", b"")
            cmd = [sys.executable, str(script), str(before), str(after), "--members", "pkg/*.py"]
            result = subprocess.run(cmd, capture_output=True, check=True)
            self.assertEqual(json.loads(result.stdout), {"ids": ["pkg/empty.py", "pkg/fixed.py", "pkg/moved.py"],
                                                        "labels": ["clear", "finding"]})
            for path in (before, after):
                with warnings.catch_warnings(), ZipFile(path, "a") as archive:
                    warnings.simplefilter("ignore", UserWarning)
                    archive.writestr("pkg/endings.py", b"duplicate")
                result = subprocess.run([*cmd[:2], str(path), str(path), *cmd[-2:]], capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b"")
                self.assertIn(b"duplicate member name", result.stderr)

    def test_streamed_digest_matches_whole_member_normalization(self):
        script = Path(__file__).with_name("plan-zip-whitespace-audit.py")
        digest = run_path(str(script))["normalized_digest"]
        for padding in (0, 65534, 65535, 65536, 131071):
            for tail in (b"", b"\r", b"\r\r", b"\r\n", b"\r\r\n", b" \r\n\r", b"\rx\n"):
                data = b"x" * padding + tail
                with self.subTest(padding=padding, tail=tail):
                    self.assertEqual(digest(BytesIO(data)), hashlib.sha256(data.replace(b"\r\n", b"\n")).digest())

    def test_partial_reply_reuses_only_confirmed_previous_paths(self):
        script = Path(__file__).with_name("plan-zip-whitespace-audit.py")
        with tempfile.TemporaryDirectory() as tmp:
            before, after = Path(tmp, "old.zip"), Path(tmp, "new.zip")
            for path in (before, after):
                with ZipFile(path, "w") as archive:
                    archive.writestr("a", "same")
                    archive.writestr("b", "same")
                    archive.writestr("c", path.name)
            first, second = Path(tmp, "one"), Path(tmp, "two")
            header = '{"release":"old.zip"}\n'
            def run(*files):
                cmd = [sys.executable, str(script), str(before), str(after), "--members", "*"]
                for file in files:
                    cmd.extend(["--previous-reply", str(file)])
                return subprocess.run(cmd, capture_output=True)
            first.write_text(header + '["a","clear"]\n["c","finding"]', encoding="utf-8")
            second.write_text(header, encoding="utf-8")
            self.assertEqual(json.loads(run(first, second).stdout)["ids"], ["b", "c"])
            self.assertEqual(json.loads(run(second).stdout)["ids"], ["a", "b", "c"])
            for invalid in ['{"release":"new.zip"}\n', header+'["a","clear"]', header+'["z","clear"]',
                            header+'["b","pending"]', header+'["b",']:
                second.write_text(invalid, encoding="utf-8")
                result = run(first, second)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")

    def test_previous_pending_order_and_membership(self):
        script = Path(__file__).with_name("plan-zip-whitespace-audit.py")
        with tempfile.TemporaryDirectory() as tmp:
            old, new = Path(tmp, "old.zip"), Path(tmp, "new.zip")
            for archive, names in [(old, "bcdez"), (new, "abcdezf")]:
                with ZipFile(archive, "w") as z:
                    for name in names:
                        if archive == new and name == "d":
                            continue
                        z.writestr(name, archive.name if name == "c" else name)
            pending = Path(tmp, "pending.json")
            def run(release, ids, *extra):
                pending.write_text(json.dumps({"release": release, "ids": ids}), encoding="utf-8")
                return subprocess.run([sys.executable, str(script), str(old), str(new), "--members", "*",
                                       "--previous-pending", str(pending), *extra], capture_output=True)
            self.assertEqual(json.loads(run(old.name, ["z","d","b"]).stdout)["ids"], ["z","b","a","c","f"])
            reply = Path(tmp, "report.jsonl")
            reply.write_text('{"release":"old.zip"}\n["e","clear"]\n', encoding="utf-8")
            self.assertEqual(json.loads(run(old.name, ["z"], "--previous-reply", str(reply)).stdout)["ids"],
                             ["z","a","b","c","f"])
            for result in [run(new.name, []), run(old.name, ["z","z"]), run(old.name, ["absent"]),
                           run(old.name, ["e"], "--previous-reply", str(reply))]:
                self.assertEqual(result.returncode, 1)
                self.assertFalse(result.stdout)

    def test_source_budget_skips_large_members_and_carries_deferred_ids(self):
        script = Path(__file__).with_name("plan-zip-whitespace-audit.py")
        with tempfile.TemporaryDirectory() as tmp:
            old, new = Path(tmp, "old.zip"), Path(tmp, "new.zip")
            with ZipFile(old, "w") as archive:
                archive.writestr("same", b"x\r\n")
            with ZipFile(new, "w") as archive:
                archive.writestr("same", b"x\n")
                for name, size in [("a",5), ("b",2), ("c",0), ("d",2)]:
                    archive.writestr(name, b"x"*size)
            cmd = [sys.executable, str(script), str(old), str(new), "--members", "*", "--max-source-bytes"]
            for cap, assigned, deferred, used in [(4, ["b","c","d"], ["a"], 4), (0, ["c"], ["a","b","d"], 0),
                                                  (9, ["a","b","c","d"], [], 9)]:
                report = json.loads(subprocess.check_output(cmd+[str(cap)]))
                self.assertEqual(report["spec"], {"ids":assigned, "labels":["clear","finding"]})
                self.assertEqual(report["sourceBytes"], used)
                self.assertRegex(report["deferred"].pop("inventorySha256"), r"^[0-9a-f]{64}$")
                self.assertEqual(report["deferred"], {"release":"new.zip","members":"*","ids":deferred})
            invalid = subprocess.run(cmd+["-1"], capture_output=True)
            self.assertEqual(invalid.returncode, 2)
            self.assertFalse(invalid.stdout)

    def test_resume_respects_previous_and_current_member_patterns(self):
        script = Path(__file__).with_name("plan-zip-whitespace-audit.py")
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp, "snapshot.zip")
            with ZipFile(archive, "w") as z:
                for name in ["a.py", "b.py", "notes.txt"]:
                    z.writestr(name, "unchanged")
            packet = Path(tmp, "queue.json")
            def run(current, previous, ids):
                packet.write_text(json.dumps({"release":archive.name,"members":previous,"ids":ids}), encoding="utf-8")
                return subprocess.run([sys.executable, str(script), str(archive), str(archive),
                                       "--members", current, "--previous-pending", str(packet)], capture_output=True)
            self.assertEqual(json.loads(run("*", "*.py", ["b.py"]).stdout)["ids"], ["b.py","notes.txt"])
            self.assertEqual(json.loads(run("*.py", "*", ["notes.txt","a.py"]).stdout)["ids"], ["a.py"])
            self.assertEqual(run("*", "*.py", ["notes.txt"]).returncode, 1)
            self.assertEqual(run("*", None, []).returncode, 1)

    def test_saved_inventory_accepts_equivalent_repack_and_rejects_changed_snapshot(self):
        script = Path(__file__).with_name("plan-zip-whitespace-audit.py")
        with tempfile.TemporaryDirectory() as tmp:
            old, new = Path(tmp, "old.zip"), Path(tmp, "snapshot.zip")
            with ZipFile(old, "w"):
                pass
            def repack(rows):
                with ZipFile(new, "w") as z:
                    for name, data in rows:
                        z.writestr(name, data)
            original = [("a.py", b"ok\r\n"), ("b.py", b"x \n"), ("other.txt", b"old")]
            repack(original)
            cmd = [sys.executable, str(script)]
            flags = ["--members", "*.py", "--max-source-bytes", "2"]
            saved = json.loads(subprocess.check_output(cmd+[str(old),str(new),*flags]))["deferred"]
            packet = Path(tmp, "pending.json")
            packet.write_text(json.dumps(saved), encoding="utf-8")
            resume = cmd+[str(new),str(new),*flags,"--previous-pending",str(packet)]
            repack([("other.txt", b"new"), ("b.py", b"x \r\n"), ("a.py", b"ok\n")])
            self.assertEqual(subprocess.run(resume, capture_output=True).returncode, 0)
            for rows in [original+[("c.py", b"")], original[1:], [("a.py", b"ok \n"), *original[1:]]]:
                repack(rows)
                result = subprocess.run(resume, capture_output=True)
                self.assertEqual(result.returncode, 1)
                self.assertFalse(result.stdout)
                self.assertIn(b"archive contents differ", result.stderr)

    def test_duplicate_queue_fields_cannot_discard_pending_work(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp, "same.zip")
            with ZipFile(archive, "w") as z:
                z.writestr("unreviewed.py", b"x ")
            packet = Path(tmp, "pending.json")
            script = Path(__file__).with_name("plan-zip-whitespace-audit.py")
            cmd = [sys.executable, str(script), str(archive), str(archive),
                   "--members", "*.py", "--previous-pending", str(packet)]
            prefix = '{"release":"same.zip","ids":["unreviewed.py"]'
            packet.write_text(prefix + "}", encoding="utf-8")
            self.assertEqual(json.loads(subprocess.check_output(cmd))["ids"], ["unreviewed.py"])
            for suffix, key in [('"ids":[]', "ids"), (r'"\u0069ds":[]', "ids"),
                                ('"release":"same.zip"', "release"),
                                ('"members":"*.txt","members":"*.py"', "members"),
                                ('"inventorySha256":null,"inventorySha256":null', "inventorySha256")]:
                packet.write_text(prefix + "," + suffix + "}", encoding="utf-8")
                result = subprocess.run(cmd, capture_output=True, text=True)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(f"Repeated pending queue field {key!r}", result.stderr)

    def test_second_pending_argument_cannot_replace_first_queue(self):
        script = Path(__file__).with_name("plan-zip-whitespace-audit.py")
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp, "same.zip")
            with ZipFile(archive, "w") as z:
                z.writestr("pending.py", "unchanged")
            packets = []
            for name, ids in [("full.json", ["pending.py"]), ("empty.json", [])]:
                packet = Path(tmp, name)
                packet.write_text(json.dumps({"release": archive.name, "ids": ids}), encoding="utf-8")
                packets.append(packet)
            for first, second in [packets, packets[::-1]]:
                result = subprocess.run([sys.executable, str(script), str(archive), str(archive),
                                         "--members", "*.py", "--previous-pending", str(first),
                                         "--previous-pending", str(second)], capture_output=True)
                self.assertEqual(result.returncode, 2)
                self.assertFalse(result.stdout)
                self.assertIn(b"one saved queue", result.stderr)
