import io
import runpy
import unittest
import warnings
from pathlib import Path
from zipfile import ZipFile

module = runpy.run_path(str(Path(__file__).with_name("locate-html-example.py")))
lookup = module["lookup"]
find_saved = module["find_saved"]


class ExampleLookupTest(unittest.TestCase):
    def test_block_and_prompt_disambiguate(self):
        data = io.BytesIO()
        with ZipFile(data, "w") as archive:
            archive.writestr("p", "<pre>listing</pre><pre>&gt;&gt;&gt; <b>x</b>\n1\n"
                             "&gt;&gt;&gt; x\n2\n\n</pre><pre>&gt;&gt;&gt; for i in x:\n"
                             "...     pass\n...</pre>")
        self.assertEqual(lookup(data, "p", 1, 2)["responseLines"], ["2", ""])
        row = lookup(data, "p", 2, 1)
        self.assertEqual(row["commandLines"], [">>> for i in x:", "...     pass", "..."])
        self.assertEqual(row["responseLines"], [])
        for block, prompt in ((0, 1), (3, 1), (1, 0), (1, 3)):
            with self.assertRaises(ValueError):
                lookup(data, "p", block, prompt)

    def test_find_saved_returns_all_exact_matches_in_page_order(self):
        data = io.BytesIO()
        with ZipFile(data, "w") as archive:
            archive.writestr("p", "<pre>&gt;&gt;&gt; x\n1\n&gt;&gt;&gt; x\n2</pre>"
                             "<pre>&gt;&gt;&gt; x\n1</pre>")
        saved = lookup(data, "p", 1, 1)
        saved.update(member="old-page", block=99, prompt=99)
        self.assertEqual(find_saved(data, "p", saved)["candidates"],
                         [{"block": 1, "prompt": 1}, {"block": 2, "prompt": 1}])
        saved["responseLines"].append("")
        self.assertEqual(find_saved(data, "p", saved)["candidates"], [])
        for invalid in (None, {}, {"commandLines": [], "responseLines": []},
                        {"commandLines": [1], "responseLines": []}):
            with self.assertRaises(ValueError):
                find_saved(data, "p", invalid)

    def test_missing_or_repeated_member(self):
        data = io.BytesIO()
        with ZipFile(data, "w") as archive, warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            archive.writestr("p", "")
            archive.writestr("p", "")
        for name, count in (("absent", 0), ("p", 2)):
            with self.assertRaisesRegex(ValueError, f"found {count}"):
                lookup(data, name, 1, 1)

    def test_find_title_lists_all_matching_paths(self):
        data = io.BytesIO()
        with ZipFile(data, "w") as archive:
            for name in ("z/index.html", "a/index.HTML"):
                archive.writestr(name, "<head><title>A &amp;   B</title></head>")
            archive.writestr("only-body.html", "<body><svg><title>A &amp; B</title></svg></body>")
        find = module["find_title"]
        self.assertEqual(find(data, " A & B ")["candidates"], ["a/index.HTML", "z/index.html"])
        self.assertEqual(find(data, "A")["candidates"], [])
        with self.assertRaises(ValueError):
            find(data, "  ")
        with ZipFile(data, "a") as archive, warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            archive.writestr("a/index.HTML", "")
        with self.assertRaisesRegex(ValueError, "Repeated HTML member"):
            find(data, "A & B")

    def test_anchor_counts_include_head_and_later_chunks(self):
        data = io.BytesIO()
        with ZipFile(data, "w") as archive:
            first = '<head><title id="x">Shared</title></head>' + " " * 9000
            archive.writestr("a.html", first + '<p id="x">text</p>')
            archive.writestr("b.html", '<title>Shared</title><br id="y"/>')
            archive.writestr("c.html", '<title>Other</title><p id="x">text</p>')
        find = module["find_title"]
        result = find(data, "Shared", "x")
        self.assertEqual(result["candidates"], ["a.html"])
        self.assertEqual(result["matchesByMember"], {"a.html": 2})
        self.assertEqual(result["elementMatches"], 2)
        self.assertEqual(find(data, "Shared", "y")["elementMatches"], 1)
        self.assertEqual(find(data, "Shared", "X")["candidates"], [])
        with self.assertRaises(ValueError):
            find(data, "Shared", "")
