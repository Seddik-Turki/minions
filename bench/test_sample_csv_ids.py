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
