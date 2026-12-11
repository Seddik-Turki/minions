"""Regression checks for quoted CSV and TSV record coordinates."""
import csv
import hashlib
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
    def test_snapshot_digest_covers_raw_bytes_and_all_plan_passes(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, "table.csv")
            raw = b"\xef\xbb\xbfkey,value\r\nFood,442\r\n"
            path.write_bytes(raw)
            pin = hashlib.sha256(raw).hexdigest().upper()
            cli = [sys.executable, Path(__file__).with_name("locate-csv-records.py"), path]
            for mode in (["--field", "key", "--equals", "Food", "--id-field", "value"],
                         ["--chunk-bytes", "64"], ["--max-chunks", "2", "--measure-bytes"]):
                self.assertEqual(subprocess.check_output(cli + mode),
                                 subprocess.check_output(cli + mode + ["--expect-sha256", pin]))
            with module["csv_input"](path, pin) as snapshot:
                path.write_bytes(raw.replace(b"442", b"443"))
                self.assertEqual(snapshot.read_bytes(), raw)
            for changed in (path.read_bytes(), raw[3:], raw.replace(b"\r\n", b"\n")):
                path.write_bytes(changed)
                failed = subprocess.run(cli + ["--chunk-records", "1", "--expect-sha256", pin], capture_output=True)
                self.assertEqual((failed.returncode, failed.stdout), (1, b""))
                self.assertIn(b"SHA-256 differs", failed.stderr)

    def test_previous_record_is_a_separate_logical_read(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, "rows.csv")
            path.write_bytes(b'key,value\r\nA,"x\r\ny"\r\n\r\nB,zz\r\nC,tt\r\n')
            cli = [sys.executable, Path(__file__).with_name("locate-csv-records.py"), path]
            for mode in (["--chunk-records", "1", "--keep-group", "key"],
                         ["--max-chunks", "3"], ["--chunk-bytes", "21"]):
                plain = json.loads(subprocess.check_output(cli + mode))
                enriched = json.loads(subprocess.check_output(cli + mode + ["--previous-record"]))
                spans = [chunk.pop("previousRecord") for chunk in enriched["chunks"]]
                self.assertEqual(spans, [None, {"firstLine": 2, "lastLine": 3},
                                         {"firstLine": 5, "lastLine": 5}])
                self.assertEqual(enriched, plain)

    def test_one_column_missing_records_keep_their_lines_in_worker_plans(self):
        for newline in ("\n", "\r\n"):
            data = newline.join(["a", "1", "", '""', "0", ""])
            result = locate(io.StringIO(data), "a", "", "a", None)
            self.assertEqual((result["records"], result["matches"]), (4, 2))
            self.assertEqual([(r["firstLine"], r["lastLine"]) for r in result["items"]],
                             [(3, 3), (4, 4)])
            for opts in ({"size": 2}, {"max_chunks": 2}):
                chunks = module["plan_chunks"](io.StringIO(data), **opts)["chunks"]
                self.assertEqual([(r["firstLine"], r["lastLine"], r["records"]) for r in chunks],
                                 [(2, 3, 2), (4, 5, 2)])
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp, "single.csv")
                path.write_bytes(data.encode())
                with path.open(encoding="utf-8", newline="") as stream:
                    plan = module["plan_byte_chunks"](stream, len(data.encode()), ",", None)
                self.assertEqual(plan["records"], 4)
                self.assertEqual(plan["chunks"][0]["packetBytes"], len(data.encode()))

    def test_group_without_match_has_no_witness(self):
        data = "id,site,delay,dep\na,X,1,0\nb,Y,,\nc,X,,1\nd,Z,,\n"
        result = locate(io.StringIO(data), "delay", "", "id", None, group_by=["site"],
                        where_present=["dep"], include_empty_groups=True)
        self.assertEqual((result["groups"], result["matches"], result["omittedGroups"]), (3, 1, 0))
        self.assertEqual([r["records"] for r in result["items"]], [2, 1, 1])
        self.assertEqual(sum(r["records"] for r in result["items"]), result["records"])
        self.assertEqual([(r["values"]["site"], r["id"], r["firstLine"], r["lastLine"], r["count"])
                          for r in result["items"]],
                         [("X", "c", 4, 4, 1), ("Y", None, None, None, 0), ("Z", None, None, None, 0)])

    def test_where_present_requires_each_nonempty_field(self):
        data = "id,delay,dep,site\na,,0,X\nb,,,X\nc,, ,X\nd,,1,\ne,1,1,X\n"
        result = locate(io.StringIO(data), "delay", "", "id", 10, where_present=["dep", "site"])
        self.assertEqual([item["id"] for item in result["items"]], ["a", "c"])
        with self.assertRaisesRegex(ValueError, "unknown"):
            locate(io.StringIO(data), "delay", "", None, 0, where_present=["unknown"])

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
        with self.assertRaisesRegex(ValueError, "group at line 4; first run starts at line 2") as error:
            plan("ABA")
        self.assertIn("(key 'A')", str(error.exception))
        with self.assertRaisesRegex(ValueError, "exceeds 3") as error:
            plan("AAAA")
        self.assertIn("ending on line 5 (key 'A')", str(error.exception))
        multiline = 'g,h,note\nx,y,first\n\nx,y,"two\nlines"\n'
        with self.assertRaises(ValueError) as error:
            module["plan_chunks"](io.StringIO(multiline), 1, group_field=["g", "h"])
        self.assertIn("ending on line 5 (key ('x', 'y'))", str(error.exception))

    def test_require_one_match_counts_records_before_grouping_or_limiting(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "records.csv"
            src.write_text("id,site\na,X\na,X\nb,X\n", encoding="utf8")
            script = Path(__file__).with_name("locate-csv-records.py")
            for key, expected in (("a", 3), ("b", 0), ("absent", 3)):
                for options in (["--limit", "0"], ["--group-by", "site", "--id-field", "id", "--json-lines"]):
                    cmd = [sys.executable, str(script), str(src), "--field", "id", "--equals", key, *options]
                    plain = subprocess.check_output(cmd)
                    gated = subprocess.run(cmd + ["--require-one-match"], capture_output=True)
                    self.assertEqual(gated.returncode, expected)
                    self.assertEqual(gated.stdout, plain)
                    self.assertEqual(gated.stderr, b"")

    def test_union_selects_each_row_once_before_shared_filters(self):
        text = ("id,a,b,site,note\n1,x,y,A,ok\n2,x,z,A,ok\n3,w,y,A,ok\n"
                "4,x,y,B,ok\n5,w,y,A,\n6,w,z,A,ok\n")
        result = module["locate"](io.StringIO(text), "a", "x", "id", 10,
                                  or_equals=[("b", "y"), ("a", "x")],
                                  where_equals=[("site", "A")], where_present=["note"])
        self.assertEqual(result["matches"], 3)
        self.assertEqual([r["id"] for r in result["items"]], ["1", "2", "3"])

    def test_match_ranges_minimize_reads_then_lines(self):
        plan = module["match_ranges"]
        items = [{"firstLine": a, "lastLine": b} for a, b in [(2, 3), (5, 5), (6, 7)]]
        self.assertEqual(plan(items, 4), [
            {"firstLine": 2, "lastLine": 3, "matches": 1},
            {"firstLine": 5, "lastLine": 7, "matches": 2},
        ])
        self.assertEqual(plan([], 4), [])
        with self.assertRaisesRegex(ValueError, "lines 2-3 exceeds 1"):
            plan(items, 1)

    def test_match_ranges_against_all_partitions(self):
        from itertools import product

        for widths in product((1, 2), repeat=4):
            for gaps in product((0, 1, 3), repeat=3):
                items = []
                first = 2
                for width, gap in zip(widths, (*gaps, 0)):
                    items.append({"firstLine": first, "lastLine": first + width - 1})
                    first += width + gap
                for cap in range(max(widths), 9):
                    candidates = []
                    for cuts in product((False, True), repeat=3):
                        starts = [0] + [i for i, cut in enumerate(cuts, 1) if cut]
                        lengths = [items[j-1]["lastLine"] - items[i]["firstLine"] + 1
                                   for i, j in zip(starts, starts[1:] + [4])]
                        if max(lengths) <= cap:
                            candidates.append((len(lengths), sum(lengths)))
                    ranges = module["match_ranges"](items, cap)
                    lengths = [r["lastLine"] - r["firstLine"] + 1 for r in ranges]
                    self.assertEqual((len(ranges), sum(lengths)), min(candidates))
                    self.assertLessEqual(max(lengths), cap)
                    offset = 0
                    for r in ranges:
                        batch = items[offset:offset + r["matches"]]
                        self.assertEqual(r["firstLine"], batch[0]["firstLine"])
                        self.assertEqual(r["lastLine"], batch[-1]["lastLine"])
                        offset += len(batch)
                    self.assertEqual(offset, len(items))
                    for setup in (0, 1, 5):
                        ranges = module["match_ranges"](items, cap, setup)
                        lines = sum(r["lastLine"] - r["firstLine"] + 1 for r in ranges)
                        expected = min((n * setup + total, n) for n, total in candidates)
                        self.assertEqual((len(ranges) * setup + lines, len(ranges)), expected)

    def test_composite_group_keys_preserve_field_boundaries(self):
        text = "a,b\nx,y|z\nx,y|z\nx|y,z\nx|y,z\n"
        groups = ["a", "b"]
        plan = module["plan_chunks"]
        result = plan(io.StringIO(text), 3, group_field=groups)
        self.assertEqual([chunk["records"] for chunk in result["chunks"]], [2, 2])
        with self.assertRaisesRegex(ValueError, "group at line 6; first run starts at line 2") as error:
            plan(io.StringIO(text + "x,y|z\n"), 3, group_field=groups)
        self.assertIn("(key ('x', 'y|z'))", str(error.exception))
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
