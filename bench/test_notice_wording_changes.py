"""Check release comparisons when matching notice counts stay constant."""
import hashlib
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile


class NoticeWordingTest(unittest.TestCase):
    def test_citations_count_lf_records_in_archive_member(self):
        survey = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))
        with TemporaryDirectory() as directory:
            wheel = Path(directory) / "pip-1-py3-none-any.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("pip-1.dist-info/METADATA", "Metadata-Version: 2.4\nLicense-File: NOTICE\n\n")
                archive.writestr("pip-1.dist-info/NOTICE", "header\r\n\fnext\rmark\u0085row\u2028word\nfoo\u00a0bar\r\n\nend")
            literal, = survey["find_notice_text"]([wheel], "foo\u00a0bar")
            wrapped, = survey["find_wrapped_notice_text"]([wheel], "foo bar end")
            self.assertEqual(literal["firstLine"], 3)
            self.assertEqual((wrapped["firstLine"], wrapped["lastLine"]), (3, 5))

    def test_notice_digest_matches_raw_bytes_and_current_paths(self):
        read = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))["read_notice_body"]
        payload = "\ufeffCr\u00e9dit\r\n".encode("utf-8")
        digest = hashlib.sha256(payload).hexdigest()
        with TemporaryDirectory() as directory:
            for version, body in [("1", payload), ("2", payload.replace(b"\r\n", b"\n"))]:
                wheel = Path(directory) / f"pip-{version}-py3-none-any.whl"
                root = f"pip-{version}.dist-info/"
                with ZipFile(wheel, "w") as archive:
                    archive.writestr(root + "METADATA", "Metadata-Version: 2.4\nLicense-File: NOTICE\n\n")
                    archive.writestr(root + "NOTICE", body)
                    archive.writestr(root + "LICENSE.txt", body)
                    archive.writestr("pip/_vendor/example/NOTICE", payload)
                if version == "1":
                    result = read(wheel, digest.upper())
                    self.assertEqual(result["paths"], [root + "LICENSE.txt", root + "NOTICE"])
                    self.assertEqual(result["text"].encode("utf-8"), payload)
                    self.assertEqual(result["sha256"], digest)
                else:
                    with self.assertRaisesRegex(ValueError, "No declared or project notice"):
                        read(wheel, digest)
                    self.assertEqual(read(wheel, hashlib.sha256(body).hexdigest())["text"].encode("utf-8"), body)

    def test_notice_chunks_fit_escaped_text_at_code_point_boundaries(self):
        survey = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))
        chunk = survey["notice_chunk_body"]
        notice = {"sha256": "a" * 64, "paths": ["NOTICE"], "text": 'a"\n\U0001f600\\' * 4}
        for start in range(len(notice["text"]) + 1):
            for end in range(start + 1, len(notice["text"]) + 1):
                value = {**notice, "start": start, "end": end, "total": len(notice["text"]),
                         "text": notice["text"][start:end]}
                body = survey["compact_json_line"](value)
                self.assertEqual(chunk(notice, start, len(body)), body)
                self.assertEqual(chunk(notice, start, 8192, end), body)
                if start + 1 < end:
                    self.assertLess(json.loads(chunk(notice, start, len(body) - 1, end))["end"], end)
                if end > start + 1:
                    smaller = chunk(notice, start, len(body) - 1)
                    self.assertEqual(json.loads(smaller)["end"], end - 1)
        eof = len(notice["text"])
        self.assertEqual(json.loads(chunk(notice, eof, 1024))["text"], "")
        with self.assertRaises(ValueError):
            chunk(notice, eof + 1, 1024)
        for stop in (0, -1, eof + 1):
            with self.assertRaises(ValueError):
                chunk(notice, 0, 1024, stop)
        self.assertEqual(chunk(notice, eof, 1024, eof), chunk(notice, eof, 1024))

    def test_stable_count_can_hide_four_distinct_changes(self):
        compare = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))["notice_wording_changes"]
        before = {"gone": "source text", "kept-a": "source text", "kept-b": "other"}
        after = {"new": "source text", "kept-a": "other", "kept-b": "source\ntext"}
        with TemporaryDirectory() as directory:
            wheels = []
            for version, prefix, files in [("1", "", before), ("2", "licenses/", after)]:
                wheel = Path(directory) / f"pip-{version}-py3-none-any.whl"
                root = f"pip-{version}.dist-info/"
                with ZipFile(wheel, "w") as archive:
                    archive.writestr(root + "METADATA", "Metadata-Version: 2.4\n" +
                                     "".join(f"License-File: {name}\n" for name in files) + "\n")
                    for name, payload in files.items():
                        archive.writestr(root + prefix + name, payload)
                wheels.append(wheel)
            baseline, change = compare(wheels, "source text")
        self.assertEqual(baseline, {"release": "1", "inventory": 3, "matching": 2})
        self.assertEqual(change, {"release": "2", "inventory": 3, "matching": 2,
                                  "addedMatchingPaths": ["new"], "removedMatchingPaths": ["gone"],
                                  "gainedWording": ["kept-b"], "lostWording": ["kept-a"]})
