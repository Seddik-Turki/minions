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
    def locate(self, root, target, *options, extra=(), lookup_args=(ROOT, "demo")):
        with tempfile.TemporaryDirectory() as folder:
            archive = Path(folder) / "fixture.tar"
            with tarfile.open(archive, "w") as tar:
                for name, text in [(ROOT, root), (TARGET, target), *extra]:
                    raw = text.encode()
                    entry = tarfile.TarInfo(name)
                    entry.size = len(raw)
                    tar.addfile(entry, io.BytesIO(raw))
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            return subprocess.run([sys.executable, str(SCRIPT), str(archive), *lookup_args,
                                   "--expect-archive-sha256", digest, *options], capture_output=True, text=True)

    def test_digest_cites_archived_bytes_and_finds_every_installation_copy(self):
        root = '{"dependencies":{"demo":"1"}}'
        body = '{"name":"demo","version":"1"}'
        digest = hashlib.sha256(body.encode()).hexdigest()
        nested = "package/node_modules/@scope/alias/package.json"
        copies = [(nested, body), ("package/example/package.json", body),
                  ("package/node_modules/spaced/package.json", body + " ")]
        result = self.locate(root, body, "--show-manifest-sha256", extra=copies)
        self.assertEqual(json.loads(result.stdout)["manifestSha256"], digest)
        for query, expected in [(digest.upper(), [nested, TARGET]), ("0" * 64, [])]:
            result = self.locate(root, body, "--find-manifest-sha256", query, extra=copies, lookup_args=())
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), expected)
        conflict = self.locate(root, body, "--find-manifest-sha256", digest)
        self.assertEqual((conflict.returncode, conflict.stdout), (2, ""))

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

    def test_final_manifest_distinguishes_two_installed_copies(self):
        root = '{"dependencies":{"demo":"1"}}'
        demo = '{"name":"demo","version":"1","dependencies":{"leaf":"2"}}'
        leaf = '{"name":"leaf","version":"2"}'
        top = "package/node_modules/leaf/package.json"
        nested = "package/node_modules/demo/node_modules/leaf/package.json"
        copies = [(top, leaf), (nested, leaf)]
        for follow, expected in [((), TARGET), (("--follow", "leaf"), nested)]:
            with self.subTest(expected=expected):
                plain = self.locate(root, demo, *follow, extra=copies)
                match = self.locate(root, demo, *follow, "--expect-target-manifest", expected, extra=copies)
                self.assertEqual(match.returncode, 0, match.stderr)
                self.assertEqual(match.stdout, plain.stdout)
                wrong = self.locate(root, demo, *follow, "--expect-target-manifest", top, extra=copies)
                self.assertEqual(wrong.returncode, 1)
                self.assertEqual(wrong.stdout, "")
                self.assertIn(top, wrong.stderr)
                self.assertIn(expected, wrong.stderr)

    def test_ordered_manifest_expectations(self):
        root = '{"dependencies":{"demo":"1"}}'
        demo = '{"name":"demo","version":"1","dependencies":{"leaf":"2"}}'
        leaf = "package/node_modules/leaf/package.json"
        copies = [(leaf, '{"name":"leaf","version":"2"}')]
        plain = self.locate(root, demo, "--follow", "leaf", extra=copies)
        self.assertEqual(plain.returncode, 0)
        for paths, code in [([TARGET, leaf], 0), ([leaf, leaf], 1), ([TARGET, TARGET], 1),
                            ([TARGET], 2), ([TARGET, leaf, leaf], 2)]:
            with self.subTest(paths=paths):
                options = [arg for path in paths for arg in ("--expect-hop-manifest", path)]
                result = self.locate(root, demo, "--follow", "leaf", "--expect-target-manifest", leaf,
                                     *options, extra=copies)
                self.assertEqual(result.returncode, code, result.stderr)
                self.assertEqual(result.stdout, "" if code else plain.stdout)

    def test_search_paths_stop_at_first_installed_manifest(self):
        root = '{"dependencies":{"demo":"1"}}'
        demo = '{"name":"demo","version":"1","dependencies":{"leaf":"1"}}'
        leaf = '{"name":"leaf","version":"1"}'
        top = "package/node_modules/leaf/package.json"
        nested = "package/node_modules/demo/node_modules/leaf/package.json"
        for copies, trace in [([(top, leaf)], [nested, top]), ([(top, leaf), (nested, leaf)], [nested])]:
            result = self.locate(root, demo, "--follow", "leaf", "--show-search-paths", extra=copies)
            self.assertEqual(result.returncode, 0, result.stderr)
            first, second = json.loads(result.stdout)
            self.assertEqual(first.pop("searchPaths"), [TARGET])
            self.assertEqual(second.pop("searchPaths"), trace)
            plain = self.locate(root, demo, "--follow", "leaf", extra=copies)
            self.assertEqual([first, second], json.loads(plain.stdout))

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
