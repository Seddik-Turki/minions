import io
from pathlib import Path
import runpy
import unittest
from zipfile import ZipFile
import zlib


lookup = runpy.run_path(str(Path(__file__).with_name("lookup-sphinx-object.py")))["lookup"]
HEADER = b"# Sphinx inventory version 2\n# Project: Example\n# Version: 1.0\n# compressed using zlib\n"


class InventoryLookupTest(unittest.TestCase):
    def test_qualified_and_suffix(self):
        lines = ("open py:function 1 general.html#$ -\n"
                 "m.open py:function 1 m.html#$ Display name\n"
                 "m.reopen py:function 1 m.html#$ -\n"
                 "Thing.open py:method 1 thing.html#$ -\n")
        with ZipFile(io.BytesIO(), "w") as archive:
            archive.writestr("docs/objects.inv", HEADER + zlib.compress(lines.encode()))
            result = lookup(archive, "open", "py:function")
            self.assertEqual(result["project"], "Example")
            self.assertEqual(result["version"], "1.0")
            self.assertEqual(result["matches"], [{"name":"open", "uri":"general.html#open"}])
            names = [m["name"] for m in lookup(archive, "open", "py:function", True)["matches"]]
            self.assertEqual(names, ["m.open", "open"])
            self.assertEqual(lookup(archive, "missing", "py:function")["matches"], [])

    def test_reverse_lookup_keeps_aliases_and_roles(self):
        lines = ("X py:class 1 page.html#$ -\nX py:data 1 page.html#X -\n"
                 "alias py:data 1 page.html#X -\nX py:data 1 page.html#X -\n")
        with ZipFile(io.BytesIO(), "w") as archive:
            archive.writestr("objects.inv", HEADER + zlib.compress(lines.encode()))
            hits = lookup(archive, target_uri="page.html#X")["matches"]
            self.assertEqual(hits, [{"name":"X","role":"py:class"}, {"name":"X","role":"py:data"},
                                    {"name":"alias","role":"py:data"}])
            self.assertEqual(lookup(archive, target_uri="page.html#x")["matches"], [])

    def test_ambiguous_inventory_or_invalid_payload(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            archive.writestr("a/objects.inv", HEADER + zlib.compress(b"broken"))
            with self.assertRaisesRegex(ValueError, "payload line 1"):
                lookup(archive, "x", "py:data")
            archive.writestr("b/objects.inv", b"")
            with self.assertRaisesRegex(ValueError, "found 2"):
                lookup(archive, "x", "py:data")
