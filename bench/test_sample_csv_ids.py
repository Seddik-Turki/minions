import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class MergeSampleTests(unittest.TestCase):
    def test_worker_packet_validation(self):
        script = Path(__file__).with_name("sample-csv-ids.py")
        clean = '{"spec":{"count":1,"seed":"audit","blankColumn":null,"idColumn":"id"},"ids":["01"]}'
        with tempfile.TemporaryDirectory() as tmp:
            packet = Path(tmp, "worker.json")
            cmd = [sys.executable, str(script), str(packet), "--merge", "--count", "1",
                   "--id", "id", "--seed", "audit"]
            packet.write_text(clean, encoding="utf-8-sig")
            result = subprocess.run(cmd, check=True, capture_output=True)
            self.assertEqual(json.loads(result.stdout)["ids"], ["01"])
            for original, replacement, diagnostic in [
                ('"ids":["01"]', '"ids":["01"],"ids":[]', "Repeated JSON field"),
                ('"count":1', '"count":2,"count":1', "Repeated JSON field"),
                ('"count":1', '"count":true', "Sample settings differ"),
                ('"count":1', '"count":1.0', "Sample settings differ"),
            ]:
                with self.subTest(replacement=replacement):
                    packet.write_text(clean.replace(original, replacement), encoding="utf-8")
                    result = subprocess.run(cmd, capture_output=True)
                    self.assertEqual(result.returncode, 1)
                    self.assertEqual(result.stdout, b"")
                    self.assertIn(diagnostic, result.stderr.decode())

    def test_expected_shard_roster(self):
        script = Path(__file__).with_name("sample-csv-ids.py")
        cmd = [sys.executable, str(script), "--id", "id", "--seed", "test"]
        with tempfile.TemporaryDirectory() as tmp:
            packets = []
            for label, rows in (("A", "01\n"), ("B", "")):
                source = Path(tmp, label + ".csv")
                source.write_text("id\n" + rows)
                packet = source.with_suffix(".json")
                packet.write_bytes(subprocess.check_output(cmd + ["--shard-id", label, str(source)]))
                packets.append(packet)
            merge = cmd + ["--merge", "--expect-shard", "A", "--expect-shard", "B"]
            certified = json.loads(subprocess.check_output(merge + ["--retry-plan"] + packets))
            self.assertTrue(certified["certified"])
            self.assertTrue(certified["rosterVerified"])
            self.assertEqual(certified["retryPackets"], [])
            self.assertEqual(certified["ids"], ["01"])
            missing = subprocess.run(merge + ["--retry-plan", packets[0]], capture_output=True)
            self.assertEqual(missing.returncode, 1)
            self.assertEqual(missing.stdout, b"")
            result = subprocess.check_output(merge + list(reversed(packets)))
            self.assertEqual(result, subprocess.check_output(cmd + ["--merge"] + packets))
            for inputs, message in [([packets[0]], "Missing shard IDs"), (packets + [packets[1]], "repeated")]:
                result = subprocess.run(merge + inputs, capture_output=True)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")
                self.assertIn(message, result.stderr.decode())

    def test_stale_sample_from_same_shard(self):
        script = Path(__file__).with_name("sample-csv-ids.py")
        cmd = [sys.executable, str(script), "--id", "id", "--seed", "audit"]
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp, "data.csv")
            packet = Path(tmp, "packet.json")
            merge = cmd + ["--merge", "--expect-shard", "EWR", str(packet)]
            for revision, value in [("old", "obsolete"), ("new", "current")]:
                source.write_text("id\n" + value + "\n")
                packet.write_bytes(subprocess.check_output(cmd + [str(source), "--shard-id", "EWR"]))
                self.assertEqual(json.loads(subprocess.check_output(merge))["ids"], [value])
                for stamped in (False, True):
                    if stamped:
                        packet.write_bytes(subprocess.check_output(
                            cmd + [str(source), "--shard-id", "EWR", "--source-revision", revision]))
                    result = subprocess.run(merge + ["--source-revision", "new"], capture_output=True)
                    if stamped and revision == "new":
                        self.assertEqual(result.returncode, 0)
                        self.assertEqual(json.loads(result.stdout)["spec"]["sourceRevision"], "new")
                        self.assertEqual(json.loads(result.stdout)["ids"], ["current"])
                    else:
                        self.assertEqual(result.returncode, 1)
                        self.assertEqual(result.stdout, b"")

    def test_reuse_samples_certifies_shallow_cutoff(self):
        import hashlib
        ids = sorted("abcdef", key=lambda s: hashlib.sha256(("audit/" + s).encode()).digest())
        cmd = [sys.executable, str(Path(__file__).with_name("sample-csv-ids.py")),
               "--seed", "audit", "--id", "id"]
        with tempfile.TemporaryDirectory() as tmp:
            def packet(name, values, depth):
                source = Path(tmp, name + ".csv")
                source.write_text("id\n" + "".join(v + "\n" for v in values))
                target = source.with_suffix(".json")
                target.write_bytes(subprocess.check_output(cmd + [str(source), "--count", str(depth)]))
                return str(target)

            deep = packet("deep", [ids[0], ids[3], ids[4]], 4)
            shallow = packet("shallow", [ids[1], ids[2]], 1)
            merge = cmd + ["--merge", deep, shallow, "--reuse-samples", "--count"]
            self.assertEqual(json.loads(subprocess.check_output(merge + ["2"]))["ids"], ids[:2])
            for args in [merge + ["3"], merge + ["5"], cmd + ["--merge", deep, shallow, "--count", "2"]]:
                result = subprocess.run(args, capture_output=True)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")
            packet("deep", [ids[0], ids[3]], 1)
            for order in [(deep, shallow), (shallow, deep)]:
                result = subprocess.run(cmd + ["--merge", "--reuse-samples", "--count", "3", *order],
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertEqual(result.stderr.splitlines(),
                                 [f"{path}: sample depth cannot certify the requested count" for path in (deep, shallow)])
                plan = subprocess.run(cmd + ["--merge", "--retry-plan", "--count", "3", *order],
                                      capture_output=True, text=True)
                self.assertEqual(plan.returncode, 3)
                self.assertEqual(plan.stderr, "")
                report = json.loads(plan.stdout)
                self.assertFalse(report["certified"])
                self.assertFalse(report["rosterVerified"])
                self.assertEqual(report["retryPackets"], [deep, shallow])
                self.assertNotIn("ids", report)
            packet("deep", [ids[0], ids[3], ids[4]], 4)
            packet("shallow", [], 1)
            self.assertEqual(json.loads(subprocess.check_output(merge + ["5"]))["ids"],
                             [ids[0], ids[3], ids[4]])

    def test_exact_filters_are_part_of_the_packet_contract(self):
        script = Path(__file__).with_name("sample-csv-ids.py")
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp, "source.csv")
            source.write_text("id,month,delay,site\na,1,,A\nb,01,,A\nc,1,0,A\nd,1,,B\n")
            cmd = [sys.executable, str(script), "--id", "id", "--where-blank", "delay", "--seed", "audit"]
            month = ["--where-equals", "month", "1"]
            site = ["--where-equals", "site", "A"]
            packet = Path(tmp, "sample.json")
            packet.write_bytes(subprocess.check_output(cmd + month + site + [source]))
            self.assertEqual(json.loads(packet.read_bytes())["ids"], ["a"])
            self.assertEqual(subprocess.check_output(cmd + site + month + ["--merge", packet]), packet.read_bytes())
            for flags in ([], month, site + ["--where-equals", "month", "01"]):
                result = subprocess.run(cmd + flags + ["--merge", packet], capture_output=True)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")
