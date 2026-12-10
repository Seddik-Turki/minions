"""Exercise citation ambiguity through the packaged locator's command-line interface."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("locate-npm-dependency.py")
ROOT = "package/package.json"
TARGET = "package/node_modules/demo/package.json"


class ManifestCitationTest(unittest.TestCase):
    def locate(self, root, target, *options):
        with tempfile.TemporaryDirectory() as folder:
            archive = Path(folder) / "fixture.tar"
            with tarfile.open(archive, "w") as tar:
                for name, text in [(ROOT, root), (TARGET, target)]:
                    raw = text.encode()
                    entry = tarfile.TarInfo(name)
                    entry.size = len(raw)
                    tar.addfile(entry, io.BytesIO(raw))
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            return subprocess.run([sys.executable, str(SCRIPT), str(archive), ROOT, "demo",
                                   "--expect-archive-sha256", digest, *options], capture_output=True, text=True)

    def test_duplicate_fields_do_not_produce_a_citation(self):
        root = '{"dependencies":{"demo":"1"}}'
        target = '{"name":"demo","version":"1"}'
        for requester, dependency, member, key in [
            ('{"dependencies":{"demo":"1","demo":"2"}}', target, ROOT, "demo"),
            (root, r'{"name":"demo","version":"1","\u0076ersion":"2"}', TARGET, "version"),
            (root, '{"name":"demo","version":"2","version":"1"}', TARGET, "version"),
        ]:
            with self.subTest(requester=requester, dependency=dependency):
                result = self.locate(requester, dependency)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(member, result.stderr)
                self.assertIn(key, result.stderr)

    def test_distinct_objects_can_repeat_a_key(self):
        result = self.locate('{"dependencies":{"demo":"1"},"devDependencies":{"demo":"2"}}',
                             '{"name":"demo","version":"1"}')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["declared"], "1")

    def test_optional_lookup_is_explicit_and_preserves_overrides(self):
        target = '{"name":"demo","version":"2"}'
        optional_only = '{"optionalDependencies":{"demo":"^2"}}'
        for root in (optional_only, '{"dependencies":{"demo":"1"},"optionalDependencies":{"demo":"^2"}}'):
            with self.subTest(root=root):
                default = self.locate(root, target)
                self.assertEqual(default.returncode, 1)
                self.assertEqual(default.stdout, "")
                self.assertIn("--include-optional", default.stderr)
                result = self.locate(root, target, "--include-optional")
                self.assertEqual(result.returncode, 0, result.stderr)
                row = json.loads(result.stdout)
                self.assertEqual((row["declared"], row["declarationField"]), ("^2", "optionalDependencies"))
