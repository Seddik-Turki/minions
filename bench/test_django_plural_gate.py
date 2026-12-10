import json
from pathlib import Path
import runpy
import struct
import subprocess
import sys
import tempfile
import unittest


def write_plural_catalog(path, translation, original=b"cat\0cats"):
    # One GNU MO entry, with both string tables immediately after the header.
    offset = 28 + 16
    header = struct.pack("<7I", 0x950412DE, 0, 1, 28, 36, 0, 0)
    tables = struct.pack("<4I", len(original), offset, len(translation), offset + len(original) + 1)
    path.write_bytes(header + tables + original + b"\0" + translation + b"\0")


class PluralGateTest(unittest.TestCase):
    def test_named_field_review(self):
        review = runpy.run_path(str(Path(__file__).with_name("survey-django-translations.py")))["review_fields"]
        rows = {"": "header", ("plural", 0): "ignored", "n=%d": "n=%d",
                "%(a)s 100%% %(b)s": "%(b)s %(a)s 100%%",
                "menu\x04%(a)s": "%(a)s %(a)s", "use %(a)s": "use %(b)s",
                "keep %(a)s": "keep %(a) r", "escape %%": "escape %%"}
        result = review(rows)
        self.assertEqual(result["eligible"], 4)
        self.assertEqual([r["reasons"] for r in result["findings"]],
                         [["occurrenceCount"], ["fieldSet"], ["nonPlainDirective", "fieldSet"]])
        self.assertEqual(result["findings"][0]["context"], "menu")
        self.assertEqual(result["findings"][0]["actual"], {"a": 2})

    def test_one_missing_slot_and_base_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            primary, base = Path(tmp) / "primary.mo", Path(tmp) / "base.mo"
            write_plural_catalog(primary, b"cat")
            write_plural_catalog(base, b"chat\0chats")
            tool = Path(__file__).with_name("survey-django-translations.py")
            cmd = [sys.executable, str(tool), str(primary), "--lookup-plural", "cat", "cats"]
            for flags, status, sources in [
                (["--count", "1"], 0, ["catalog"]),
                (["--count", "1", "--count", "2"], 3, ["catalog", "fallback"]),
                (["--count", "1", "--count", "2", "--fallback-catalog", str(base)], 0, ["catalog", "catalog"]),
                (["--count", "2", "--fallback-catalog", str(base), "--context", "missing"], 3, ["fallback"]),
            ]:
                with self.subTest(flags=flags):
                    plain = subprocess.check_output(cmd + flags)
                    gated = subprocess.run(cmd + flags + ["--require-catalog-entry"], capture_output=True)
                    self.assertEqual((gated.returncode, gated.stdout, gated.stderr), (status, plain, b""))
                    self.assertEqual([row["source"] for row in json.loads(plain)], sources)

    def test_singular_lookup_records_catalog_and_exact_context(self):
        with tempfile.TemporaryDirectory() as tmp:
            primary, base = Path(tmp) / "primary.mo", Path(tmp) / "base.mo"
            write_plural_catalog(primary, b"Mai", original=b"May")
            write_plural_catalog(base, b"May", original=b"alt. month\x04May")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-django-translations.py")),
                   str(primary), "--lookup-message", "May", "--fallback-catalog", str(base)]
            for flags, text, origin, code in [
                ([], "Mai", primary, 0),
                (["--context", "alt. month"], "May", base, 0),
                (["--context", ""], "May", None, 3),
                (["--context", "unknown"], "May", None, 3),
            ]:
                with self.subTest(flags=flags):
                    plain = subprocess.check_output(cmd + flags)
                    gated = subprocess.run(cmd + flags + ["--require-catalog-entry"], capture_output=True)
                    self.assertEqual((gated.returncode, gated.stdout, gated.stderr), (code, plain, b""))
                    row = json.loads(plain)
                    self.assertEqual(row["template"], text)
                    self.assertEqual(row["catalogPath"], str(origin) if origin else None)
            write_plural_catalog(primary, b"chat\0chats")
            cmd[4] = "cat"
            row = json.loads(subprocess.check_output(cmd + ["--require-catalog-entry"]))
            self.assertEqual((row["template"], row["catalogPath"]), ("chat", str(primary)))
