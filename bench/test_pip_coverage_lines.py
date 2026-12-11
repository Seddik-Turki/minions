import json
import runpy
import unittest
from pathlib import Path


survey = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))
coverage_directives = survey["coverage_directives"]


class CoverageLinesTest(unittest.TestCase):
    def test_compare_noqa_locations_preserves_duplicates(self):
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from zipfile import ZipFile

        compare = survey["compare_noqa_locations"]
        with TemporaryDirectory() as directory:
            wheels = {}
            for version, text in {"old": "f() # noqa\nf() # noqa\n",
                                  "moved": "\nf() # noqa\nf() # noqa\n",
                                  "fewer": "f() # noqa\n",
                                  "empty": "s = '# noqa'\n"}.items():
                wheels[version] = Path(directory) / (version + ".whl")
                with ZipFile(wheels[version], "w") as archive:
                    archive.writestr("m.py", text)
                    archive.writestr("sub/m.py", "\n" + text)
            with patch.dict(compare.__globals__, pinned_wheel=lambda _, v: wheels[v]):
                def report(a, b, path="m.py"):
                    return compare(directory, a, b, path)
                moved = report("old", "moved")
                self.assertEqual(moved["status"], "coordinates-only")
                self.assertEqual(moved["changes"], [{"sourcePrefix": "f()", "comment": "# noqa",
                                                     "beforeLines": [1, 2], "afterLines": [2, 3]}])
                self.assertEqual(report("old", "fewer")["status"], "inventory-changed")
                self.assertEqual(report("empty", "empty")["changes"], [])
                self.assertEqual(report("old", "old")["status"], "unchanged")
                self.assertNotIn("afterPath", moved)
                renamed = compare(directory, "old", "old", "m.py", after_member="sub/m.py")
                self.assertEqual(renamed["afterPath"], "sub/m.py")
                self.assertEqual(renamed["changes"], moved["changes"])
                missing = compare(directory, "old", "old", "m.py", after_member="absent.py")
                self.assertEqual(missing["status"], "missing-member")
                self.assertEqual([r["present"] for r in missing["releases"]], [True, False])
                self.assertIsNone(report("old", "empty", "missing.py")["changes"])

    def test_match_source_line_distinguishes_empty_neighbor_from_eof(self):
        from unittest.mock import patch

        lookup = survey["matching_source_lines"]
        source = b"  x\r\n\r\n  x\r\n"
        with patch.dict(lookup.__globals__, read_python_member=lambda *args: (Path("demo.whl"), source)):
            def matches(quote, **context):
                return lookup(".", "1", "m.py", quote, **context)["lines"]
            self.assertEqual(matches("  x"), [1, 3])
            self.assertEqual(matches("  x", following=""), [1])
            self.assertEqual(matches("  x", previous=""), [3])
            self.assertEqual(matches("", previous="  x", following="  x"), [2])
            self.assertEqual(matches("x"), [])
            self.assertEqual(matches("  x", at_file_end=True), [3])
            self.assertEqual(matches("", at_file_end=True), [])

    def test_fitted_span_uses_largest_whole_character_that_fits(self):
        text = 'a"\\\t' + chr(0x1f600) + 'b' * 15
        span = {"version": "1", "member": "m.py", "start": "3:8",
                "end": f"3:{8+len(text.encode())}", "text": text}
        bodies = [survey["compact_json_line"]({**span, "end": f"3:{8+len(text[:i].encode())}",
                                               "text": text[:i]}) for i in range(1, len(text)+1)]
        for limit in range(len(bodies[-1])+2):
            expected = max((b for b in bodies if len(b) <= limit), key=len, default=bodies[0])
            self.assertEqual(survey["fitted_span_body"](span, limit), expected)
        with self.assertRaisesRegex(ValueError, "single-line"):
            survey["fitted_span_body"]({**span, "end": "4:0"}, 4096)

    def test_small_cap_does_not_serialize_the_entire_long_line(self):
        from unittest.mock import patch

        fit = survey["fitted_span_body"]
        encode = survey["compact_json_line"]
        span = {"version": "1", "member": "m.py", "start": "1:0", "end": "1:1000000",
                "text": "x" * 1000000}
        sizes = []
        def measured(value):
            sizes.append(len(value["text"]))
            return encode(value)
        with patch.dict(fit.__globals__, compact_json_line=measured):
            result = fit(span, 256)
        self.assertEqual(len(result), 256)
        self.assertLessEqual(max(sizes), 256)

    def test_eol_span_returns_numeric_completion_target_on_every_page(self):
        from unittest.mock import patch

        lookup = survey["python_source_span"]
        text = chr(0x1f600) * 30
        source = (text + "\r\n\n").encode()
        with patch.dict(lookup.__globals__, read_python_member=lambda *args: (None, source)):
            start, pieces = "1:0", []
            while True:
                span = lookup(".", "1", "m.py", start, "eol")
                page = json.loads(survey["fitted_span_body"](span, 110))
                self.assertEqual(page["lineEnd"], "1:120")
                self.assertTrue(page["text"])
                pieces.append(page["text"])
                start = page["end"]
                if start == page["lineEnd"]:
                    break
            self.assertGreater(len(pieces), 1)
            self.assertEqual("".join(pieces), text)
            blank = lookup(".", "1", "m.py", "2:0", "eol")
            self.assertEqual((blank["end"], blank["lineEnd"], blank["text"]), ("2:0", "2:0", ""))
            with self.assertRaisesRegex(ValueError, "outside source"):
                lookup(".", "1", "m.py", "3:0", "eol")

    def test_source_span_uses_utf8_boundaries_and_exclusive_end(self):
        from unittest.mock import patch

        lookup = survey["python_source_span"]
        lines = ["'\u00e9\u00e9'; a+b", "", "last", ""]
        with patch.dict(lookup.__globals__, read_python_member=lambda *args: (None, "\n".join(lines).encode())):
            def quote(start, end):
                return lookup(".", "1", "module.py", start, end)["text"]

            self.assertEqual(quote("1:8", "1:9"), "a")
            self.assertEqual(quote("1:10", "3:2"), "b\n\nla")
            self.assertEqual(quote("2:0", "2:0"), "")
            for start, end in [("1:2", "1:3"), ("1:9", "1:8"), ("3:0", "3:5"),
                               ("4:0", "4:0"), ("0:0", "1:0")]:
                with self.subTest(start=start, end=end), self.assertRaises(ValueError):
                    quote(start, end)

    def test_source_span_reads_declared_encoding_without_parsing_syntax(self):
        import hashlib
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from zipfile import ZipFile

        lookup = survey["python_source_span"]
        with TemporaryDirectory() as temp:
            directory = Path(temp)
            wheel = directory / "pip-1-py3-none-any.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("pip/example.py", b"# coding: latin-1\r\nprint 'caf\xe9'\r\n")
            pin = hashlib.sha256(wheel.read_bytes()).hexdigest()
            with patch.dict(lookup.__globals__["PUBLISHED"], {wheel.name: pin}):
                self.assertEqual(lookup(directory, "1", "pip/example.py", "2:7", "2:12")["text"],
                                 "caf\u00e9")
                with self.assertRaises(SyntaxError):
                    survey["parsed_python_member"](directory, "1", "pip/example.py")

    def test_main_guard_ranges_exclude_else_and_nested_or_compound_conditions(self):
        import ast
        from unittest.mock import patch

        lines = ["if ('__main__' ==", "    __name__):", "    go()", "else:", "    skip()",
                 "if enabled:", "    if __name__ == '__main__': nested()",
                 "if enabled and __name__ == '__main__': compound()",
                 "if __name__ == '__main__': again()"]
        lookup = survey["main_guard_lines"]
        with patch.dict(lookup.__globals__, parsed_python_member=lambda *args: (None, ast.parse("\n".join(lines)), lines)):
            result = lookup(".", "1", "module.py")
        self.assertEqual(result["matches"], [
            {"line": 1, "endLine": 3, "sourceLines": lines[:3]},
            {"line": 9, "endLine": 9, "sourceLines": lines[8:]}])

    def test_file_noqa_requires_a_standalone_tool_marker(self):
        source = (b'# Flake8: NOQA\r\n  # ruff: noqa: F401\r'
                  b'x = 1  # ruff: noqa\ntext = "# flake8: noqa"\n'
                  b'# noqa: E123\n# ruff: noquality')
        self.assertEqual(survey["file_noqa_directives"](source, "example.py"), [
            {"line": 1, "source": "# Flake8: NOQA"},
            {"line": 2, "source": "  # ruff: noqa: F401"}])

    def test_noqa_matches_only_the_initial_comment_marker(self):
        source = (b'x = "# noqa"\r\n' b'x = 2  # NOQA: E123\r'
                  b'# flake8: noqa\n# noqaExtra\n#noqa')
        self.assertEqual(survey["noqa_directives"](source, "example.py"), [
            {"line": 2, "source": "x = 2  # NOQA: E123"},
            {"line": 5, "source": "#noqa"}])

    def test_scoped_rows_use_outer_to_inner_definition_spans(self):
        source = (b"class Service:\n    async def fetch(self):\n"
                  b"        def inner():\n            return 1  # pragma: no cover\n"
                  b"        return inner()  # pragma: no cover\n"
                  b"fallback = None  # pragma: no cover\n")
        rows = survey["scoped_coverage_directives"](source, "example.py")
        scopes = [(row["line"], [(s["name"], s["line"], s["endLine"]) for s in row["definitionSpans"]])
                  for row in rows]
        self.assertEqual(scopes, [(4, [("Service", 1, 5), ("fetch", 2, 5), ("inner", 3, 4)]),
                                  (5, [("Service", 1, 5), ("fetch", 2, 5)]), (6, [])])

    def test_pinned_docstrings_keep_each_scoped_occurrence(self):
        from hashlib import sha256
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from zipfile import ZipFile

        source = b"# coding: latin-1\r\n'module'\r\nclass A:\r\n    async def f(self):\r\n        'caf\xe9'\r\n    def f(self): 'again'"
        lookup = survey["docstring_lines"]
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "pip-1-test.whl"
            with ZipFile(path, "w") as archive:
                archive.writestr("example.py", source)
            with patch.dict(survey["PUBLISHED"], {path.name: sha256(path.read_bytes()).hexdigest()}):
                def rows(owner):
                    return lookup(path.parent, "1", "example.py", owner)["matches"]
                self.assertEqual([r["line"] for r in rows("<module>")], [2])
                self.assertEqual(rows("f"), [])
                self.assertEqual(rows("A.f"), [
                    {"line": 5, "endLine": 5, "sourceLines": ["        'caf\u00e9'"]},
                    {"line": 6, "endLine": 6, "sourceLines": ["    def f(self): 'again'"]}])

    def test_doctest_examples_preserve_order_and_inline_flags(self):
        from hashlib import sha256
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from zipfile import ZipFile

        source = b'"""\n>>> state = []\n>>> print(state)  # doctest: +ELLIPSIS, -SKIP\n[...]\n"""'
        with TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "pip-1-test.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("example.py", source)
            with patch.dict(survey["PUBLISHED"], {wheel.name: sha256(wheel.read_bytes()).hexdigest()}):
                result = survey["docstring_lines"](wheel.parent, "1", "example.py", "<module>", examples=True)
        match, = result["matches"]
        first, second = match["examples"]
        self.assertEqual((match["line"], match["endLine"]), (1, 5))
        self.assertEqual(first, {"source": "state = []\n", "expectedOutput": "", "expectedException": None,
                                 "inlineOptions": {}})
        self.assertEqual(second["expectedOutput"], "[...]\n")
        self.assertEqual(second["inlineOptions"], {"ELLIPSIS": True, "SKIP": False})
        encoded = survey["compact_doctest_packet"](result)
        self.assertEqual(encoded.count(b"\n"), 1)
        self.assertTrue(encoded.endswith(b"\n"))
        compact = json.loads(encoded)
        defaults = compact.pop("exampleDefaults")
        self.assertEqual(compact["matches"][0]["examples"][0], {"source": first["source"]})
        for row in compact["matches"]:
            row["examples"] = [defaults | example for example in row["examples"]]
        self.assertEqual(compact, result)

    def test_directives_follow_physical_lines_and_keep_original_text(self):
        lines = [b"# coding: latin-1", b'label = "# pragma: no cover"',
                 b"if label:  # pragma: no cover caf\xe9  ", b"    pass"]
        expected = [{"line": 3, "source": lines[2].decode("latin-1")}]
        for endings in [(b"\n",) * 3, (b"\r\n",) * 3, (b"\r",) * 3, (b"\r", b"\r\n", b"\n")]:
            with self.subTest(endings=endings):
                source = b"".join(line + end for line, end in zip(lines[:-1], endings)) + lines[-1]
                self.assertEqual(coverage_directives(source, "example.py"), expected)
