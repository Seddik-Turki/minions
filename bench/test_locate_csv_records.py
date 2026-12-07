"""Regression checks for quoted CSV and TSV record coordinates."""
import csv
import io
import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


module = runpy.run_path(str(Path(__file__).with_name("locate-csv-records.py")))
locate = module["locate"]


class RecordSpanTest(unittest.TestCase):
    def test_omission_gate_preserves_both_report_formats(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rows.csv"
            path.write_text("id,kind,team\n1,x,A\n2,x,A\n3,x,B\n", encoding="utf8")
            base = [sys.executable, Path(__file__).with_name("locate-csv-records.py"), path]
            for extra in ([], ["--group-by", "team"]):
                required = 2 if extra else 3
                for output in ([], ["--json-lines"]):
                    for match, limit, expected in (("x", required-1, 3), ("x", required, 0), ("z", 0, 0)):
                        args = base + ["--field", "kind", "--equals", match, "--id-field", "id",
                                       "--limit", str(limit)] + extra + output
                        with self.subTest(args=args):
                            plain = subprocess.check_output(args)
                            gated = subprocess.run(args + ["--require-no-omissions"], capture_output=True)
                            self.assertEqual(gated.returncode, expected)
                            self.assertEqual(gated.stdout, plain)
                            self.assertEqual(gated.stderr, b"")
            rejected = subprocess.run(base + ["--chunk-records", "2", "--require-no-omissions"],
                                      capture_output=True)
            self.assertEqual(rejected.returncode, 2)

    def test_all_groups_returns_each_first_span_and_count(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rows.csv"
            path.write_text("id,g,x\n" + "".join(f"{i},{i},v\n" for i in range(25)) +
                            "25,0,v\n", encoding="utf8")
            cli = [sys.executable, Path(__file__).with_name("locate-csv-records.py"), path]
            match = cli + ["--field", "x", "--equals", "v"]
            grouped = match + ["--id-field", "id", "--group-by", "g"]
            result = json.loads(subprocess.check_output(grouped + ["--all-groups"]))
            self.assertEqual(result, json.loads(subprocess.check_output(grouped + ["--limit", "25"])))
            self.assertEqual((result["groups"], result["omittedGroups"]), (25, 0))
            self.assertEqual((result["items"][0]["id"], result["items"][0]["count"]), ("0", 2))
            for args in (match + ["--all-groups"], grouped + ["--limit", "1", "--all-groups"],
                         cli + ["--chunk-records", "1", "--all-groups"]):
                self.assertEqual(subprocess.run(args, capture_output=True).returncode, 2)

    def test_budget_after_physical_newline_conversion(self):
        raw = b'\xef\xbb\xbfid,v\r1,"a\nb"\r\n\r2,c'
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rows.csv"
            cli = [sys.executable, Path(__file__).with_name("locate-csv-records.py"), path]
            for style, ending in (("lf", b"\n"), ("crlf", b"\r\n")):
                converted = ending.join(raw.splitlines())
                for mode in (["--chunk-records", "2", "--measure-bytes"], ["--chunk-bytes", "24"]):
                    path.write_bytes(converted)
                    expected = json.loads(subprocess.check_output(cli + mode))
                    path.write_bytes(raw)
                    result = json.loads(subprocess.check_output(cli + mode + ["--packet-newlines", style]))
                    self.assertEqual(result.pop("packetNewlines"), style)
                    self.assertEqual(result, expected)

    def test_group_examples_count_later_matches_and_keep_first_span(self):
        text = 'id,f,g,p\n1,x,A,"a\nb"\n2,x,A,\n3,x,A, \n4,y,A,\n'
        def sample(limit):
            return locate(io.StringIO(text), "f", "x", "id", limit,
                          group_by=["g"], group_presence=["p"])
        self.assertEqual(sample(1), {"records": 4, "matches": 3, "groups": 2,
                                    "omittedGroups": 1, "items": [
            {"values": {"g": "A"}, "present": {"p": True}, "id": "1",
             "firstLine": 2, "lastLine": 3, "count": 2}]})
        self.assertEqual(sample(0)["omittedGroups"], 2)
        self.assertEqual(sample(2)["items"][1]["count"], 1)

    def test_exact_filters_apply_together_before_counting_or_grouping(self):
        text = "id,status,site,team\n1,,A,x\n2,,A, x\n3,,B,x\n4,ok,A,x\n5,,A,x\n"
        filters = [("site", "A"), ("team", "x")]
        def filtered(**options):
            return locate(io.StringIO(text), "status", "", "id", 1, where_equals=filters, **options)
        self.assertEqual(filtered(), {"records": 5, "matches": 2, "omitted": 1,
                                      "items": [{"id": "1", "firstLine": 2, "lastLine": 2}]})
        self.assertEqual(filtered(group_by=["site"])["items"][0]["count"], 2)
        with self.assertRaisesRegex(ValueError, "unknown"):
            locate(io.StringIO(text), "status", "", None, 0, where_equals=[("unknown", "")])

    def test_chunk_ranges_cover_complete_records(self):
        text = '"two\nline",v\na,1\n\nb,"start\nend"\nc,3\n'
        self.assertEqual(module["plan_chunks"](io.StringIO(text), 2), {
            "headerLastLine": 2, "records": 3,
            "chunks": [{"firstLine": 3, "lastLine": 6, "records": 2},
                       {"firstLine": 7, "lastLine": 7, "records": 1}],
        })
        with self.assertRaisesRegex(ValueError, "expected 2"):
            module["plan_chunks"](io.StringIO("a,b\n1,2\n3\n"), 1)

    def test_keep_group_respects_capacity_and_rejects_split_keys(self):
        def plan(keys):
            return module["plan_chunks"](io.StringIO("k\n" + "\n".join(keys)), 3, group_field="k")
        chunks = plan("AABBC")["chunks"]
        self.assertEqual([(c["firstLine"], c["lastLine"], c["records"]) for c in chunks],
                         [(2, 3, 2), (4, 6, 3)])
        with self.assertRaisesRegex(ValueError, "Nonconsecutive"):
            plan("ABA")
        with self.assertRaisesRegex(ValueError, "exceeds 3"):
            plan("AAAA")

    def test_composite_group_keys_preserve_field_boundaries(self):
        text = "a,b\nx,y|z\nx,y|z\nx|y,z\nx|y,z\n"
        groups = ["a", "b"]
        plan = module["plan_chunks"]
        result = plan(io.StringIO(text), 3, group_field=groups)
        self.assertEqual([chunk["records"] for chunk in result["chunks"]], [2, 2])
        with self.assertRaisesRegex(ValueError, "Nonconsecutive"):
            plan(io.StringIO(text + "x,y|z\n"), 3, group_field=groups)
        with self.assertRaisesRegex(ValueError, "exactly one header"):
            plan(io.StringIO(text), 3, group_field=["a", "missing"])

    def test_packet_bytes_preserve_source_and_range_boundaries(self):
        script = Path(__file__).with_name("locate-csv-records.py")
        header = b'\xef\xbb\xbf"id\r\nkey",value\r'
        first = '"a",\u00e9\r\n\n"b","multi\rline"\n'.encode()
        last = b'c,end'
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "records.csv"
            path.write_bytes(header + first + b"\n" + last)
            for mode in ("--chunk-records", "--max-chunks"):
                args = [sys.executable, script, path, mode, "2", "--measure-bytes"]
                report = json.loads(subprocess.check_output(args))
                self.assertEqual(report["headerBytes"], len(header))
                self.assertEqual([c["packetBytes"] for c in report["chunks"]],
                                 [len(header + first), len(header + last)])
            path.write_bytes(header)
            report = json.loads(subprocess.check_output(args))
            self.assertEqual(report["headerBytes"], len(header))
            self.assertEqual(report["chunks"], [])

    def test_byte_cap_counts_only_interior_gaps(self):
        script = Path(__file__).with_name("locate-csv-records.py")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "records.csv"
            path.write_bytes(b"id,v\r\na,1\r\n\r\na,2\r\n\r\nb,3")
            cmd = [sys.executable, script, path, "--keep-group", "id", "--chunk-bytes"]
            for limit, expected in [(23, [(2, 6, 23)]), (22, [(2, 4, 18), (6, 6, 9)]),
                                    (18, [(2, 4, 18), (6, 6, 9)])]:
                report = json.loads(subprocess.check_output(cmd + [str(limit)]))
                self.assertEqual([(c["firstLine"], c["lastLine"], c["packetBytes"])
                                  for c in report["chunks"]], expected)
            rejected = subprocess.run(cmd + ["17"], capture_output=True, text=True)
            self.assertEqual((rejected.returncode, rejected.stdout), (1, ""))
            self.assertIn("Lines 2-4 with header require 18 bytes", rejected.stderr)

    def test_cli_validates_budget_before_opening_file(self):
        script = Path(__file__).with_name("locate-csv-records.py")
        with tempfile.TemporaryDirectory() as directory:
            missing = Path(directory) / "missing.csv"
            for flag in ("--chunk-records", "--max-chunks"):
                for value in ("0", "-1"):
                    with self.subTest(flag=flag, value=value):
                        result = subprocess.run([sys.executable, script, missing, flag, value],
                                                capture_output=True, text=True)
                        self.assertEqual(result.returncode, 2)
                        self.assertEqual(result.stdout, "")
                        self.assertIn(f"{flag}: must be positive", result.stderr)
                result = subprocess.run([sys.executable, script, missing, flag, "1"],
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode, 1)
                self.assertIn("Could not read CSV", result.stderr)

    def test_fixed_assignment_budget(self):
        plan = module["plan_chunks"]
        text = "k\nA\nA\nB\nB\nB\nC\nC\n"
        for key, expected in ((None, [4, 3]), ("k", [5, 2])):
            result = plan(io.StringIO(text), group_field=key, max_chunks=2)
            self.assertEqual([c["records"] for c in result["chunks"]], expected)
            self.assertEqual(result["minimumRowLimit"], max(expected))
            empty = plan(io.StringIO("k\n"), group_field=key, max_chunks=2)
            self.assertEqual((empty["minimumRowLimit"], empty["chunks"]), (0, []))

    def test_counts_need_only_the_matching_field(self):
        text = "status,note\npending,one\ndone,two\npending,three\n"
        self.assertEqual(locate(io.StringIO(text), "status", "pending", None, 0),
                         {"records": 3, "matches": 2, "omitted": 2, "items": []})
        with self.assertRaisesRegex(ValueError, "--id-field is required"):
            locate(io.StringIO(text), "status", "pending", None, 1)
        with self.assertRaisesRegex(ValueError, "exactly one header"):
            locate(io.StringIO(text), "status", "pending", "missing", 0)

    def test_multiline_decoy_and_quoted_identifier(self):
        for delimiter in (",", "\t"):
            for ending in ("\n", "\r\n", "\r"):
                with self.subTest(delimiter=delimiter, ending=repr(ending)):
                    stream = io.StringIO(newline="")
                    rows = [
                        ["id", "status", "note"],
                        ["R,1", "done", ending.join(["begin", "X\tfailed\tfake", "end"])],
                        ["R\t2", "failed", 'a "quote", punctuation' + ending + "more"],
                        ["R3", "failed", "ok"],
                    ]
                    csv.writer(stream, delimiter=delimiter, lineterminator=ending,
                               quoting=csv.QUOTE_ALL).writerows(rows)
                    stream.seek(0)
                    report = locate(stream, "status", "failed", "id", 1, delimiter=delimiter)
                    self.assertEqual(report, {
                        "records": 3, "matches": 2, "omitted": 1,
                        "items": [{"id": "R\t2", "firstLine": 5, "lastLine": 6}],
                    })


if __name__ == "__main__":
    unittest.main()
