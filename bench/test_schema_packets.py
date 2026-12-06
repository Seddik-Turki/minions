import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile


spec = importlib.util.spec_from_file_location("schema_replay", Path(__file__).with_name("replay-schema-dialects.py"))
replay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(replay)


class SchemaPacketTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "suite.zip"
        root = "JSON-Schema-Test-Suite-" + replay.REVISION
        self.schema = {"$ref": "http://localhost:1234/check.json#yes"}
        self.remote = {"$defs": {"a": {"$anchor": "yes", "type": "integer"}}}
        with ZipFile(self.path, "w") as archive:
            group = {"description": "revealing group title", "schema": self.schema, "tests": [
                {"description": "valid example", "data": 1, "valid": True},
                {"description": "invalid example", "data": False, "valid": False}]}
            archive.writestr(root + "/tests/draft2020-12/sample.json", json.dumps([group]))
            archive.writestr(root + "/remotes/check.json", json.dumps(self.remote))
        pin = patch.object(replay, "ARCHIVE_SHA256", hashlib.sha256(self.path.read_bytes()).hexdigest())
        pin.start()
        self.addCleanup(pin.stop)

    def case(self, reveal=False):
        return replay.lookup_case(self.path, "draft2020-12", "sample.json", "0", "1", reveal)

    def test_worker_packet_and_parent_key(self):
        expected = dict(revision=replay.REVISION, dialect="draft2020-12", file="sample.json",
                        groupIndex=0, testIndex=1, schema=self.schema, data=False)
        self.assertEqual(self.case(), expected)
        self.assertEqual(self.case(True), {**expected, "expectedValid": False})

    def test_remote_preserves_fragment_and_entire_document(self):
        result = replay.lookup_remote(self.path, self.schema["$ref"])
        self.assertEqual(result, dict(revision=replay.REVISION, documentUri="http://localhost:1234/check.json",
                                      fragment="yes", schema=self.remote))

    def test_changed_archive_rejected_by_both_lookups(self):
        with ZipFile(self.path, "a") as archive:
            archive.writestr("extra.txt", "off pin")
        for lookup in (self.case, lambda: replay.lookup_remote(self.path, self.schema["$ref"])):
            with self.assertRaisesRegex(ValueError, "Expected pinned"):
                lookup()

    def test_open_archive_keeps_verified_bytes(self):
        with replay.pinned_archive(self.path) as archive:
            self.path.write_bytes(b"replacement")
            self.assertEqual(json.loads(archive.read("JSON-Schema-Test-Suite-" + replay.REVISION +
                                                     "/remotes/check.json")), self.remote)
