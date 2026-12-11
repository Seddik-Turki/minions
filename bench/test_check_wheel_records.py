"""Offline CLI regression checks for a reviewer-pinned wheel."""
import base64
import csv
import hashlib
import io
from itertools import combinations
import random
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
import warnings
from zipfile import ZipFile, ZipInfo


SCRIPT = Path(__file__).with_name("check-wheel-records.py")
RECORD = "example-1.dist-info/RECORD"
PAYLOAD = "example/data,part.txt"


class PinnedWheelTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.wheel = Path(folder.name) / "example.whl"
        checksum = base64.urlsafe_b64encode(hashlib.sha256(b"abc").digest()).decode().rstrip("=")
        self.row = (PAYLOAD, "sha256=" + checksum, "3")
        self.rows = [self.row, (RECORD, "", "")]

    def test_comparison_separates_changed_bytes_and_unknown_modes(self):
        other = self.wheel.with_name("after.whl")
        for path, mode in [(self.wheel, 0o644), (other, 0o755)]:
            with ZipFile(path, "w") as wheel:
                for name in ("same", "edited", "unknown", "type-change"):
                    info = ZipInfo(name)
                    info.create_system = 0 if name == "unknown" and path == other else 3
                    file_type = 0o120000 if name == "type-change" and path == other else 0o100000
                    info.external_attr = (file_type | mode) << 16
                    wheel.writestr(info, b"xyz" if name == "edited" and path == other else b"abc")
        output = subprocess.check_output([sys.executable, str(SCRIPT), "--compare-permissions",
                                          str(self.wheel), str(other)])
        self.assertEqual(json.loads(output), {
            "sharedFiles": 4, "comparableUnixFiles": 3,
            "differentUnixTypes": [{"path": "type-change", "beforeType": "100000", "afterType": "120000"}],
            "permissionOnlyChanges": [{"path": "same", "beforeMode": "0644", "afterMode": "0755",
                                       "sha256": hashlib.sha256(b"abc").hexdigest()}]})

        grouped = json.loads(subprocess.check_output([sys.executable, str(SCRIPT), "--group-permissions",
                                                      "--compare-permissions", str(self.wheel), str(other)]))
        expected = json.loads(output)
        row, = expected.pop("permissionOnlyChanges")
        expected["permissionGroups"] = [[row["beforeMode"], row["afterMode"], [[row["path"], row["sha256"]]]]]
        self.assertEqual(grouped, expected)

    def test_special_permission_bits_are_reported_with_unchanged_rwx(self):
        other = self.wheel.with_name("after.whl")
        for archive, extra in ((self.wheel, 0), (other, 0o1000)):
            with ZipFile(archive, "w") as wheel:
                member = ZipInfo("example/data.txt")
                member.create_system = 3
                member.external_attr = (0o100644 | extra) << 16
                wheel.writestr(member, b"sample")
        report = json.loads(subprocess.check_output([sys.executable, str(SCRIPT), "--compare-permissions",
                                                     str(self.wheel), str(other)]))
        self.assertEqual([(r["beforeMode"], r["afterMode"]) for r in report["permissionOnlyChanges"]],
                         [("0644", "1644")])

    def build(self, rows, data=b"abc", extra=None, payload_name=PAYLOAD):
        manifest = io.StringIO(newline="")
        csv.writer(manifest).writerows(rows)
        with ZipFile(self.wheel, "w") as archive:
            archive.writestr(payload_name, data)
            archive.writestr(RECORD, manifest.getvalue())
            if extra:
                archive.writestr(extra, b"")
        return hashlib.sha256(self.wheel.read_bytes()).hexdigest()

    def test_cache_workers_agree_with_exhaustive_cuts(self):
        cuts_for = runpy.run_path(str(SCRIPT))["worker_cuts"]
        rng = random.Random(194)
        for n in range(1, 8):
            for _ in range(10):
                sets = [{(b, b*3) for b in range(5) if rng.randrange(2)} for _ in range(n)]
                inventories = [(None, None, None, items) for items in sets]
                for workers in range(1, n+1):
                    for depths in ([0]*workers, [1]*workers, [3]*workers, [rng.randrange(4) for _ in range(workers)]):
                        overhead = rng.choice([0, 1, 65536])
                        def score(cuts):
                            totals = []
                            start = 0
                            for end, depth in zip(cuts, depths):
                                total = 0
                                for i in range(start, end):
                                    new = sets[i].difference(*sets[max(start, i-depth):i])
                                    total += sum(size + overhead for _, size in new)
                                totals.append(total)
                                start = end
                            return max(totals), sum(totals), cuts
                        choices = (c + (n,) for c in combinations(range(1, n), workers-1))
                        self.assertEqual(cuts_for(inventories, depths, overhead), min(choices, key=score))

    def test_worker_histories_cli(self):
        digest = self.build(self.rows)
        cmd = [sys.executable, str(SCRIPT)] + ["--pinned-wheel", str(self.wheel), digest]*4
        def run(*args):
            return subprocess.run(cmd + list(args), capture_output=True)
        uniform = run("--cache-history", "2", "--cache-workers", "2")
        self.assertEqual(uniform.returncode, 0)
        self.assertEqual(uniform.stdout, run("--worker-histories", "2", "2").stdout)
        mixed = json.loads(run("--worker-histories", "0", "2").stdout)
        self.assertEqual([len(g["wheels"]) for g in mixed["workers"]], [1, 3])
        for args in (["-1"], ["0"]*5, ["2", "--cache-history", "2"], ["2", "--cache-workers", "1"]):
            result = run("--worker-histories", *args)
            self.assertEqual((result.returncode, result.stdout), (2, b""))

    def test_cache_plan_verifies_all_inputs_before_output(self):
        digest = self.build(self.rows)
        pin = ["--pinned-wheel", str(self.wheel), digest]
        for depth, reads, peak in ((0, 2, 0), (1, 1, 3)):
            cmd = [sys.executable, str(SCRIPT), "--cache-history", str(depth), *pin, *pin]
            plan = json.loads(subprocess.check_output(cmd))
            self.assertEqual((plan["payloadReads"], plan["bytesFetched"], plan["peakRetainedBytes"]),
                             (reads, 3 * reads, peak))
            self.assertEqual(plan["wheels"][-1]["retainedBytesAfter"], 0)
            bad = subprocess.run(cmd[:-1] + ["0"*64], capture_output=True)
            self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def check(self, pin, exit_code, message, *flags):
        proc = subprocess.run([sys.executable, str(SCRIPT), str(self.wheel), "--expected-sha256", pin, *flags],
                              text=True, capture_output=True, check=False)
        self.assertEqual(proc.returncode, exit_code, proc.stderr)
        self.assertIn(message, proc.stderr if exit_code else proc.stdout)
        if exit_code:
            self.assertEqual(proc.stdout, "")
            self.assertNotIn("Traceback", proc.stderr)

    def test_member_digest_batch_follows_request_order(self):
        empty = base64.urlsafe_b64encode(hashlib.sha256(b"").digest()).decode().rstrip("=")
        pin = self.build([self.row, ("empty", "sha256=" + empty, "0"), self.rows[-1]], extra="empty")
        cmd = [sys.executable, str(SCRIPT), str(self.wheel), "--expected-sha256", pin]
        args = ["--member-sha256", "empty", "--member-sha256", PAYLOAD, "--member-sha256", "empty"]
        first = ["empty", hashlib.sha256(b"").hexdigest()]
        second = [PAYLOAD, hashlib.sha256(b"abc").hexdigest()]
        self.assertEqual(json.loads(subprocess.check_output(cmd + args)), [first, second, first])
        self.check(pin, 2, "No verified payload", *args, "--member-sha256", "missing")

    def test_digest_output_waits_for_complete_audit(self):
        self.check(self.build(self.rows), 0, hashlib.sha256(b"abc").hexdigest(), "--member-sha256", PAYLOAD)
        self.check(self.build(self.rows), 2, "No verified payload", "--member-sha256", RECORD)
        bad = ("later.txt", self.row[1], "0")
        pin = self.build([self.row, bad, self.rows[-1]], extra="later.txt")
        self.check(pin, 2, "Original payload differs", "--member-sha256", PAYLOAD)

    def test_casefold_gate_compares_full_member_paths(self):
        empty = base64.urlsafe_b64encode(hashlib.sha256(b"").digest()).decode().rstrip("=")
        for extra in [PAYLOAD.upper(), "other/" + PAYLOAD.split("/")[1]]:
            pin = self.build([*self.rows, (extra, "sha256=" + empty, "0")], extra=extra)
            self.check(pin, 0, "2 size/hash matches")
            if extra == PAYLOAD.upper():
                self.check(pin, 2, f"{PAYLOAD!r} and {extra!r}", "--require-casefold-unique")
            else:
                self.check(pin, 0, "2 size/hash matches", "--require-casefold-unique")

    def test_casefold_error_round_trips_across_pipe_encodings(self):
        self.wheel = self.wheel.with_name("caf\u00e9.whl")
        old, extra = "demo/Stra\u00dfe.txt", "demo/STRASSE.txt"
        empty = base64.urlsafe_b64encode(hashlib.sha256(b"").digest()).decode().rstrip("=")
        rows = [(old, *self.row[1:]), (extra, "sha256=" + empty, "0"), (RECORD, "", "")]
        pin = self.build(rows, extra=extra, payload_name=old)
        proc = subprocess.run([sys.executable, str(SCRIPT), str(self.wheel), "--expected-sha256", pin,
                               "--require-casefold-unique"], capture_output=True,
                              env={**os.environ, "PYTHONIOENCODING": "cp1252"})
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(proc.stdout, b"")
        self.assertIn(f"{old!a} and {extra!a}", proc.stderr.decode("utf-8"))

    def test_unicode_inventory_mismatch_is_readable_from_a_pipe(self):
        name = "demo/caf\u00e9.txt"
        for archive_only in (True, False):
            with self.subTest(archive_only=archive_only):
                rows = self.rows if archive_only else [*self.rows, (name, "", "")]
                pin = self.build(rows, extra=name if archive_only else None)
                proc = subprocess.run([sys.executable, str(SCRIPT), str(self.wheel), "--expected-sha256", pin],
                                      capture_output=True, env={**os.environ, "PYTHONIOENCODING": "cp1252"})
                self.assertEqual(proc.returncode, 2)
                self.assertEqual(proc.stdout, b"")
                counts = "(ZIP 1, RECORD 0)" if archive_only else "(ZIP 0, RECORD 1)"
                self.assertIn(f"{name!a} {counts}", proc.stderr.decode("utf-8"))

    def test_multichunk_payload_and_mutation(self):
        class BoundedReader(io.BytesIO):
            def read(self, size=-1):
                if not 0 < size <= 1 << 20:
                    raise AssertionError(f"unbounded read: {size}")
                return super().read(size)

        data = bytes(range(256)) * 8193
        digest = runpy.run_path(str(SCRIPT))["payload_digest"]
        size, original, altered = digest(BoundedReader(data), mutate=True)
        self.assertEqual(size, len(data))
        self.assertEqual(original.digest(), hashlib.sha256(data).digest())
        self.assertEqual(altered.digest(), hashlib.sha256(b"\x01" + data[1:]).digest())

    def test_empty_payload_and_mutation_target(self):
        checksum = base64.urlsafe_b64encode(hashlib.sha256(b"").digest()).decode().rstrip("=")
        pin = self.build([(PAYLOAD, "sha256=" + checksum, "0"), self.rows[1]], b"")
        self.check(pin, 0, "empty payloads 1")
        audit = runpy.run_path(str(SCRIPT))["audit"]
        with self.assertRaisesRegex(ValueError, "nonempty target: example/data,part"):
            audit(self.wheel, (pin, PAYLOAD))

    def test_unterminated_record_names_wheel_and_physical_line(self):
        with ZipFile(self.wheel, "w") as archive:
            archive.writestr(RECORD, 'example-1.dist-info/RECORD,,\r\n"unfinished\r\npath')
        pin = hashlib.sha256(self.wheel.read_bytes()).hexdigest()
        self.check(pin, 2, "example.whl: malformed RECORD CSV at physical line 3")

    def test_archive_pin(self):
        pin = self.build(self.rows)
        self.check(pin.upper(), 0, "1 size/hash matches")
        self.check("0" * 64, 2, "archive digest mismatch")
        self.check("bad", 2, "64-digit hexadecimal digest")

    def test_repeated_path_in_both_inventories(self):
        self.build(self.rows + [self.row])
        with ZipFile(self.wheel, "a") as archive, warnings.catch_warnings():
            warnings.filterwarnings("ignore", message="Duplicate name:", category=UserWarning)
            archive.writestr(PAYLOAD, b"abc")
        pin = hashlib.sha256(self.wheel.read_bytes()).hexdigest()
        self.check(pin, 2, f"{PAYLOAD!r} (ZIP 2, RECORD 2)")

    def test_matching_pin_with_invalid_contents(self):
        for label, rows, data, extra, reason in [
            ("same-size edit", self.rows, b"abd", None, f"{PAYLOAD!r}: SHA-256"),
            ("wrong size", [(PAYLOAD, self.row[1], "4"), self.rows[1]], b"abc", None,
             f"{PAYLOAD!r}: size (RECORD 4, ZIP payload 3)"),
            ("different content and size", self.rows, b"abcd", None,
             f"{PAYLOAD!r}: size (RECORD 3, ZIP payload 4), SHA-256"),
            ("duplicate manifest path", self.rows + [self.row], b"abc", None, f"{PAYLOAD!r} (ZIP 1, RECORD 2)"),
            ("unlisted payload", self.rows, b"abc", "extra.txt", "'extra.txt' (ZIP 1, RECORD 0)"),
            ("missing member", self.rows + [("gone", "", "")], b"abc", None, "'gone' (ZIP 0, RECORD 1)"),
            ("blank row", self.rows + [[]], b"abc", None, "RECORD row 3 needs a path"),
            ("four fields", [(*self.row, "extra"), self.rows[1]], b"abc", None, "RECORD row 1 needs a path"),
            ("second manifest", self.rows, b"abc", "other.dist-info/RECORD", "one top-level"),
            ("missing checksum", [(PAYLOAD, "", "3"), self.rows[1]], b"abc", None, "unsupported SHA-256"),
        ]:
            with self.subTest(label=label):
                self.check(self.build(rows, data, extra), 2, reason)
