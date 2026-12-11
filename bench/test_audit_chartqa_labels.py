import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


class BlindManifestTests(unittest.TestCase):
    def test_source_order_and_blind_assignments(self):
        with TemporaryDirectory() as directory:
            a, b = (Path(directory) / n for n in ("a.json", "b.json"))
            def write(path, labels):
                path.write_text(json.dumps([{"imgname":"a.png", "query":"Q", "label":label}
                                            for label in labels]), encoding="utf-8")
            def output(*args):
                cmd = [sys.executable, str(Path(__file__).with_name("audit-chartqa-labels.py")), *args]
                return json.loads(subprocess.check_output(cmd))
            write(a, ["first", "first"])
            write(b, ["second"])
            jobs = [{"image":"a.png", "question":"Q"}]
            self.assertEqual(output(a, b, "--blind-review"), jobs)
            for paths in [(a, b), (b, a)]:
                pins = [hashlib.sha256(path.read_bytes()).hexdigest() for path in paths]
                self.assertEqual(output(*paths, "--blind-manifest"), {"sourceSha256":pins, "assignments":jobs})
            annotations = output(a, b)["conflicts"][0]["annotations"]
            self.assertEqual([(x["source"], x["row"], x["label"]) for x in annotations],
                             [(0, 0, "first"), (0, 1, "first"), (1, 0, "second")])
            original = output(a, b, "--blind-manifest")
            write(b, ["third"])
            updated = output(a, b, "--blind-manifest")
            self.assertEqual(original["assignments"], updated["assignments"])
            self.assertNotEqual(original["sourceSha256"], updated["sourceSha256"])
            self.assertEqual(output(a, "--blind-manifest")["assignments"], [])
