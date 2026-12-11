import base64
import hashlib
import io
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

plan = runpy.run_path(str(Path(__file__).with_name("plan-wheel-import-reviews.py")))["plan"]


def wheel(members):
    stream = io.BytesIO()
    with ZipFile(stream, "w") as archive:
        for name, data in members.items():
            archive.writestr(name, data)
    return stream


class WheelReviewTests(unittest.TestCase):
    def test_added_path_sources_keep_all_old_matches(self):
        old = wheel({"p/z.py": "", "p/a.py": "", "p/old.py": "unfinished(", "other/q.py": "x=2"})
        new = wheel({"p/z.py": "", "p/a.py": "x=3", "p/new.py": "", "p/moved.py": "unfinished(", "p/only.py": "x=2"})
        result = plan(old, new, "p", added_path_sources=True)
        self.assertEqual(list(result), ["p/moved.py", "p/new.py", "p/only.py"])
        self.assertEqual(result, {"p/moved.py": ["p/old.py"], "p/new.py": ["p/a.py", "p/z.py"], "p/only.py": []})
        self.assertEqual(plan(new, new, "p", added_path_sources=True), {})

    def test_report_page_includes_header_and_whole_entries(self):
        page_for = runpy.run_path(str(Path(__file__).with_name("plan-wheel-import-reviews.py")))["report_page"]
        report = {"member": "p/a.py", "changes": [{"path": name} for name in ("one", "two", "three")]}
        page = page_for(report, 0, 1000)
        page["changes"] = report["changes"][:1]
        limit = len(json.dumps(page, separators=(",", ":")).encode()) + 1
        self.assertEqual(page_for(report, 0, limit), page)
        with self.assertRaisesRegex(ValueError, "First remaining change requires"):
            page_for(report, 0, limit - 1)
        last = page_for(report, 1, 1000)
        self.assertEqual(last["reportSha256"], page["reportSha256"])
        self.assertEqual(last["changes"], report["changes"][1:])
        self.assertEqual(page_for(report, 3, 1000)["changes"], [])
        for offset in (-1, 4):
            with self.assertRaisesRegex(ValueError, "offset"):
                page_for(report, offset, 1000)

    def test_shared_packet_byte_limit(self):
        script = Path(__file__).with_name("plan-wheel-import-reviews.py")
        with tempfile.TemporaryDirectory() as directory:
            before, after = (Path(directory) / name for name in ("old.whl", "new.whl"))
            for path, value in ((before, "1"), (after, "2")):
                path.write_bytes(wheel({"p/a.py": "from .b import x", "p/b.py": "x=" + value}).getvalue())
            cmd = [sys.executable, str(script), str(before), str(after), "--package", "p", "--shared-deltas"]
            for flags in ([], ["--group-reports"], ["--shard", "2", "2"]):
                raw = subprocess.check_output(cmd + flags)
                size = len(raw)
                self.assertTrue(raw.endswith(b"\n"))
                self.assertEqual(subprocess.check_output(cmd + flags + ["--max-reply-bytes", str(size)]), raw)
                short = subprocess.run(cmd + flags + ["--max-reply-bytes", str(size-1)], capture_output=True)
                self.assertEqual((short.returncode, short.stdout), (1, b""))
                self.assertIn(f"requires {size} bytes (limit {size-1})".encode(), short.stderr)

            full = cmd[:-1] + ["--report-delta", "p/a.py"]
            canonical = json.dumps(json.loads(subprocess.check_output(full)), separators=(",", ":")).encode() + b"\n"
            self.assertEqual(subprocess.check_output(full + ["--max-reply-bytes", str(len(canonical))]), canonical)
            short = subprocess.run(full + ["--max-reply-bytes", str(len(canonical)-1)], capture_output=True)
            self.assertEqual((short.returncode, short.stdout), (1, b""))

    def test_page_if_needed_at_full_report_boundary(self):
        script = Path(__file__).with_name("plan-wheel-import-reviews.py")
        with tempfile.TemporaryDirectory() as directory:
            paths = [Path(directory) / name for name in ("old.whl", "new.whl")]
            for version, path in enumerate(paths):
                files = {"p/main.py": "from .a import x\nfrom .b import x\nfrom .c import x"}
                files.update({f"p/{name}.py": f"x={version}" for name in "abc"})
                path.write_bytes(wheel(files).getvalue())
            cmd = [sys.executable, str(script), *map(str, paths), "--package", "p", "--report-delta", "p/main.py"]
            full = subprocess.check_output(cmd + ["--max-reply-bytes", "10000"])
            self.assertEqual(subprocess.check_output(cmd + ["--page-if-needed", "--max-reply-bytes", str(len(full))]), full)
            bounded = cmd + ["--max-reply-bytes", str(len(full)-1)]
            page = subprocess.check_output(bounded + ["--page-if-needed"])
            self.assertEqual(page, subprocess.check_output(bounded + ["--report-offset", "0"]))
            self.assertLess(len(json.loads(page)["changes"]), 3)
            for extra, rc in [([], 2), (["--max-reply-bytes", "1"], 1),
                              (["--max-reply-bytes", "500", "--report-offset", "0"], 2)]:
                result = subprocess.run(cmd + ["--page-if-needed"] + extra, capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (rc, b""))

            pin = json.loads(page)["reportSha256"]
            self.assertEqual(pin, hashlib.sha256(full).hexdigest())
            resume = bounded + ["--report-offset", str(len(json.loads(page)["changes"]))]
            expected_page = subprocess.check_output(resume)
            self.assertEqual(subprocess.check_output(resume + ["--expect-report-sha256", pin.upper()]), expected_page)
            paths[1].write_bytes(wheel({**files, "p/b.py": "x=2"}).getvalue())
            for flags in ([], ["--page-if-needed"], ["--report-offset", "1"]):
                stale = subprocess.run(bounded + flags + ["--expect-report-sha256", pin], capture_output=True)
                self.assertEqual((stale.returncode, stale.stdout), (1, b""))
                self.assertIn(b"SHA-256 differs", stale.stderr)
            bad = subprocess.run(cmd + ["--expect-report-sha256", "a" * 63], capture_output=True)
            self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def test_wheel_pins_detect_changes_outside_package(self):
        script = Path(__file__).with_name("plan-wheel-import-reviews.py")
        with tempfile.TemporaryDirectory() as directory:
            paths = [Path(directory) / name for name in ("old.whl", "new.whl")]
            for path in paths:
                path.write_bytes(wheel({"p/main.py": "", "notes.txt": path.name}).getvalue())
            pins = [hashlib.sha256(path.read_bytes()).hexdigest().upper() for path in paths]
            cmd = [sys.executable, str(script), *map(str, paths), "--package", "p", "--report-delta", "p/main.py"]
            expected = subprocess.check_output(cmd)
            self.assertEqual(subprocess.check_output(cmd + ["--expect-wheel-sha256", *pins]), expected)
            for wrong, label in [([pins[1], pins[0]], "Before"), ([pins[0], pins[0]], "After")]:
                result = subprocess.run(cmd + ["--expect-wheel-sha256", *wrong], capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (1, b""))
                self.assertIn(f"{label} wheel SHA-256 differs".encode(), result.stderr)
            bad = subprocess.run(cmd + ["--expect-wheel-sha256", pins[0], "x"*64], capture_output=True)
            self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def test_group_reports_retains_membership_and_distinct_reference_lists(self):
        old = {"p/a.py": "from .x import v", "p/b.py": "from .y import v",
               "p/c.py": "from .x import v", "p/x.py": "v=0", "p/y.py": "v=0"}
        new = {**old, "p/x.py": "v=1", "p/y.py": "v=2"}
        def packet(**options):
            return json.loads(json.dumps(plan(wheel(old), wheel(new), "p", group_reports=True, **options)))
        entries, groups = packet(shared_deltas=True)
        self.assertEqual([entry[0] for entry in entries], ["p/x.py", "p/y.py"])
        self.assertEqual(groups, [[[0], ["p/a.py", "p/c.py"]], [[1], ["p/b.py"]]])
        self.assertEqual(packet(shared_deltas=True, shard=(4, 4)), [[], []])
        with self.assertRaisesRegex(ValueError, "requires --shared-deltas"):
            packet()

    def test_added_and_removed_targets_with_cycle(self):
        old = {"p/a.py":"from .b import x", "p/b.py":"from .a import y\nfrom .c import z"}
        new = {**old, "p/c.py":"z = 2"}
        for before, after in ((old, new), (new, old)):
            direct = plan(wheel(before), wheel(after), "p")
            self.assertEqual(direct["affectedImporters"], ["p/b.py"])
            self.assertEqual(direct["addedOrModified"], sorted(after.keys() - before.keys()))
            self.assertEqual(direct["removed"], sorted(before.keys() - after.keys()))
            self.assertEqual(plan(wheel(before), wheel(after), "p", True)["affectedImporters"], ["p/a.py", "p/b.py"])

    def test_parent_initializers_of_resolved_targets(self):
        old = {"p/use.py": "from .sub.deep.target import value",
               "p/sub/deep/target.py": "value = 1", "p/__init__.py": "",
               "p/unused.py": "import p.sub.absent"}
        new = {**old, "p/__init__.py": "# revised", "p/sub/__init__.py": "# new"}
        def paths(before, after, member, include):
            report = plan(wheel(before), wheel(after), "p", report_delta=member,
                          absolute_imports=True, parent_initializers=include)
            return [change["path"] for change in report["changes"]]
        for before, after in ((old, new), (new, old)):
            self.assertEqual(paths(before, after, "p/use.py", False), [])
            self.assertEqual(paths(before, after, "p/use.py", True), ["p/__init__.py", "p/sub/__init__.py"])
            self.assertEqual(paths(before, after, "p/unused.py", True), [])

    def test_absolute_imports_within_selected_package(self):
        caller = "p/tool.py"
        old = {caller: "import p.a as a, outside.a\nfrom p.sub import child",
               "p/a.py": "import p.leaf", "p/sub/__init__.py": "", "p/leaf.py": ""}
        new = {**old, "p/leaf.py": "# changed", "p/sub/child.py": "", "outside/a.py": ""}
        def paths(**options):
            delta = plan(wheel(old), wheel(new), "p", report_delta=caller, **options)
            return [row["path"] for row in delta["changes"]]
        self.assertEqual(paths(transitive=True), [])
        self.assertEqual(paths(absolute_imports=True), [])
        self.assertEqual(paths(absolute_imports=True, transitive=True), ["p/leaf.py"])
        self.assertEqual(paths(absolute_imports=True, named_submodules=True), ["p/sub/child.py"])

    def test_named_submodule_candidates(self):
        caller = "p/sub/use.py"
        old = {caller: "from . import child as alias, attr\nfrom ..other import sub\nfrom .wild import *"}
        targets = {"p/sub/child.py": "", "p/other/sub/__init__.py": ""}
        new = {**old, **targets, "p/sub/wild/unmentioned.py": ""}
        for first, second in ((old, new), (new, old)):
            self.assertEqual(plan(wheel(first), wheel(second), "p")["affectedImporters"], [])
            delta = plan(wheel(first), wheel(second), "p", named_submodules=True, report_delta=caller)
            self.assertEqual([row["path"] for row in delta["changes"]], sorted(targets))
            result = plan(wheel(first), wheel(second), "p", named_submodules=True)
            self.assertEqual(result["affectedImporters"], [caller])

    def test_bad_source(self):
        with self.assertRaisesRegex(ValueError, "p/bad.py"):
            plan(wheel({}), wheel({"p/bad.py":"from ("}), "p")

    def test_explanation_uses_one_snapshot(self):
        a, b, c = "p/a.py", "p/b.py", "p/c.py"
        old = {a:"from .b import x", b:"from .c import x"}
        new = {**old, c:"x = 1"}
        for first, second, snapshot, change in ((old,new,"after","added"), (new,old,"before","removed")):
            answer = plan(wheel(first), wheel(second), "p", True, a)
            self.assertEqual(answer, {"member": a, "status":"affectedImporter", "snapshot":snapshot,
                                      "chain":[a,b,c], "targetChange":change})
            self.assertEqual(plan(wheel(first), wheel(second), "p", False, a)["status"], "reusable")
            self.assertEqual(plan(wheel(first), wheel(second), "p", False, c)["status"], change)
        both = {**new, c:"x = 2"}
        self.assertEqual(plan(wheel(new), wheel(both), "p", True, a)["snapshot"], "after")
        with self.assertRaisesRegex(ValueError, "Unknown Python member"):
            plan(wheel(old), wheel(new), "p", True, "p/absent.py")

    def test_delta_tracks_reachability(self):
        old = {"p/a.py":"from .b import x", "p/b.py":"from .c import y", "p/c.py":"y = 1"}
        new = {**old, "p/b.py":"from .a import x"}
        def delta(transitive):
            return plan(wheel(old), wheel(new), "p", transitive, report_delta="p/a.py")["changes"]
        def digest(text):
            return hashlib.sha256(text.encode()).hexdigest()
        b = {"path":"p/b.py", "before":digest(old["p/b.py"]), "after":digest(new["p/b.py"])}
        self.assertEqual(delta(False), [b])
        self.assertEqual(delta(True), [b, {"path":"p/c.py", "before":digest(old["p/c.py"]), "after":None}])

    def test_shared_entries_are_reused(self):
        old = {"p/a.py":"from .c import x", "p/b.py":"from .c import y", "p/c.py":"x=y=0"}
        new = {**old, "p/c.py":"x=y=1"}
        table, uses = plan(wheel(old), wheel(new), "p", shared_deltas=True)
        self.assertEqual(uses, {"p/a.py":[0], "p/b.py":[0]})
        self.assertEqual(table, [("p/c.py", hashlib.sha256(b"x=y=0").hexdigest(),
                                  hashlib.sha256(b"x=y=1").hexdigest())])
        self.assertEqual(plan(wheel(old), wheel(old), "p", shared_deltas=True), [[], {}])

    def test_report_digests_use_canonical_member_reports(self):
        old = {"p/a.py": "from . import café", "p/b.py": "from . import café"}
        new = {**old, "p/café.py": "value = 1"}
        def run(**kwargs):
            return plan(wheel(old), wheel(new), "p", named_submodules=True, **kwargs)
        result = run(report_digests=True)
        self.assertEqual(list(result), ["p/a.py", "p/b.py"])
        for index, (name, digest) in enumerate(result.items(), 1):
            body = json.dumps(run(report_delta=name), separators=(",", ":")) + "\n"
            self.assertEqual(digest, hashlib.sha256(body.encode("ascii")).hexdigest())
            self.assertEqual(run(report_digests=True, shard=(index, 2)), {name: digest})
        self.assertEqual(run(report_digests=True, digest_encoding="hex"), result)
        encoded = run(report_digests=True, digest_encoding="base64")
        self.assertEqual(encoded, {p: base64.b64encode(bytes.fromhex(h)).decode("ascii") for p, h in result.items()})
        with self.assertRaisesRegex(ValueError, "--digest-encoding"):
            run(digest_encoding="base64")
        self.assertNotEqual(*result.values())
        self.assertEqual(run(report_digests=True, shard=(3, 3)), {})
        self.assertEqual(plan(wheel(old), wheel(new), "p", report_digests=True), {})

    def test_requested_members_rebuild_local_dictionary(self):
        old = {"p/a.py": "from .x import a", "p/b.py": "from .y import b",
               "p/c.py": "from .y import c", "p/x.py": "", "p/y.py": ""}
        new = {**old, "p/x.py": "a=1", "p/y.py": "b=c=2"}
        def packet(names, **kwargs):
            return plan(wheel(old), wheel(new), "p", shared_deltas=True, requested_members=names, **kwargs)
        table, uses = packet(["p/c.py", "p/b.py"])
        self.assertEqual(list(uses), ["p/b.py", "p/c.py"])
        self.assertEqual(uses, {"p/b.py": [0], "p/c.py": [0]})
        self.assertEqual([row[0] for row in table], ["p/y.py"])
        self.assertEqual(packet([]), [[], {}])
        for invalid in (["p/a.py"] * 2, ["p/z.py"], ["p/x.py"], [1], "p/a.py", {}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                packet(invalid)
        with self.assertRaisesRegex(ValueError, "outside report roster"):
            packet(["p/c.py"], shard=(1, 2))

    def test_worker_shares_decode_independently(self):
        old = {"p/base.py":"x=0", "p/other.py":"y=0"}
        for name in "abcde":
            target = "base" if name < "d" else "other"
            old[f"p/{name}.py"] = f"from .{target} import value"
        new = {**old, "p/base.py":"x=1", "p/other.py":"y=2"}
        def packet(shard):
            return plan(wheel(old), wheel(new), "p", shared_deltas=True, shard=shard)
        whole, roster = packet(None)
        merged = {}
        for i, names in enumerate(("ab","cd","e"), 1):
            table, uses = packet((i,3))
            self.assertEqual(list(uses), [f"p/{n}.py" for n in names])
            for member, positions in uses.items():
                merged[member] = [table[j] for j in positions]
        self.assertEqual(merged, {m:[whole[j] for j in ids] for m,ids in roster.items()})
        self.assertEqual(packet((6,6)), [[],{}])
        for shard in ((0,2),(3,2),(1,0)):
            with self.assertRaises(ValueError):
                packet(shard)
