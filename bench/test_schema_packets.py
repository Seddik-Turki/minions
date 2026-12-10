from contextlib import redirect_stderr, redirect_stdout
import hashlib
import io
import sys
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

    def test_keyed_group_scores_preserve_missing_and_wrong_indices(self):
        identity, group = replay.lookup_group(self.path, "draft2020-12", "sample.json", "0")
        def score(rows):
            return replay.score_group(identity, group, {**identity, "verdicts": rows})
        self.assertEqual(score([[1, False], [0, True]])["correct"], 2)
        self.assertEqual(score([[1, True]]), {**identity, "cases": 2, "correct": 0,
                                             "missing": [0], "incorrect": [1]})
        for rows in [[[0, True], [0, True]], [[False, True]], [[0, 1]], [[-1, True]], [[2, True]]]:
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                score(rows)
        for field, value in [("revision", "other"), ("groupIndex", False), ("file", "other.json")]:
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, field):
                replay.score_group(identity, group, {**identity, field: value, "verdicts": []})
        with self.assertRaisesRegex(ValueError, "Repeated reply field"):
            json.loads('{"verdicts":[],"verdicts":[]}', object_pairs_hook=replay.unique_fields)

    def test_retry_returns_only_unanswered_cases_without_grading_hints(self):
        args = ["replay", str(self.path), "--group", "draft2020-12", "sample.json", "0"]
        reply_path = self.path.with_suffix(".json")
        def packet(extra):
            with patch.object(sys, "argv", args + extra), redirect_stdout(io.StringIO()) as output:
                replay.main()
            return json.loads(output.getvalue())
        full = packet([])
        identity = {k: full[k] for k in ("revision", "dialect", "file", "groupIndex")}
        def retry(rows):
            reply_path.write_text(json.dumps({**identity, "verdicts": rows}), encoding="utf8")
            return packet(["--retry-missing", str(reply_path)])
        self.assertEqual(retry([]), full)
        self.assertEqual(retry([[1, False]]), {**full, "cases": [[0, 1]]})
        self.assertEqual(retry([[1, True]]), {**full, "cases": [[0, 1]]})
        self.assertEqual(retry([[1, True], [0, False]]), {**full, "cases": []})
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as failure:
            retry([[0, True], [0, False]])
        self.assertEqual(failure.exception.code, 2)

    def test_score_and_retry_merge_replayed_replies(self):
        identity, _ = replay.lookup_group(self.path, "draft2020-12", "sample.json", 0)
        def save(name, rows):
            path = self.path.with_name(name)
            path.write_text(json.dumps({**identity, "verdicts": rows}), encoding="utf8")
            return str(path)
        first = save("first.json", [[0, True]])
        last = save("last.json", [[1, False]])
        conflict = save("conflict.json", [[0, False]])
        def run(flag, paths):
            cmd = ["replay", str(self.path), "--group", "draft2020-12", "sample.json", "0"]
            for path in paths:
                cmd.extend([flag, path])
            with patch.object(sys, "argv", cmd), redirect_stdout(io.StringIO()) as out, redirect_stderr(io.StringIO()) as err:
                try:
                    replay.main()
                    status = 0
                except SystemExit as exit_status:
                    status = exit_status.code
                return status, out.getvalue(), err.getvalue()
        expected = run("--score-reply", [first, last])
        self.assertEqual(expected[0], 0)
        self.assertEqual(json.loads(expected[1])["correct"], 2)
        self.assertEqual(run("--score-reply", [last, first, first]), expected)
        self.assertEqual(run("--score-reply", [first, first])[0], 3)
        self.assertEqual(json.loads(run("--retry-missing", [first, first])[1])["cases"], [[1, False]])
        self.assertEqual(json.loads(run("--retry-missing", [last, first])[1])["cases"], [])
        for flag in ("--score-reply", "--retry-missing"):
            for paths in ([first, conflict], [conflict, first]):
                status, stdout, stderr = run(flag, paths)
                self.assertEqual((status, stdout), (2, ""))
                self.assertIn("Conflicting replies for test index: 0", stderr)
