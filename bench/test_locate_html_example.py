import io
import runpy
import unittest
import warnings
from pathlib import Path
from zipfile import ZipFile

lookup = runpy.run_path(str(Path(__file__).with_name("locate-html-example.py")))["lookup"]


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

    def test_missing_or_repeated_member(self):
        data = io.BytesIO()
        with ZipFile(data, "w") as archive, warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            archive.writestr("p", "")
            archive.writestr("p", "")
        for name, count in (("absent", 0), ("p", 2)):
            with self.assertRaisesRegex(ValueError, f"found {count}"):
                lookup(data, name, 1, 1)
