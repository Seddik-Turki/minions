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
    def test_label_candidates_can_change_at_the_same_size(self):
        with tempfile.TemporaryDirectory() as tmp:
            old, new = (Path(tmp) / name for name in ("old.mo", "new.mo"))
            write_plural_catalog(old, b"Mai", original=b"month\x04May")
            write_plural_catalog(new, b"Mai", original=b"may")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-django-translations.py")),
                   str(old), "--changed-translations"]
            self.assertEqual(json.loads(subprocess.check_output(cmd + [str(old)])), [])
            self.assertEqual(json.loads(subprocess.check_output(cmd + [str(new)])), [
                {"translation": "Mai", "before": [{"context": "month", "message": "May"}],
                 "after": [{"context": None, "message": "may"}]}])
            write_plural_catalog(new, b"cat\0cats")
            changes = json.loads(subprocess.check_output(cmd + [str(new)]))
            self.assertEqual([(c["translation"], c["after"]) for c in changes], [("Mai", [])])

    def test_compare_plural_rules(self):
        with tempfile.TemporaryDirectory() as tmp:
            old, new = Path(tmp) / "old.mo", Path(tmp) / "new.mo"
            write_plural_catalog(old, b"Plural-Forms: nplurals=2; plural=n!=1;\n", original=b"")
            write_plural_catalog(new, b"Plural-Forms: nplurals=3; plural=n==0?2:n!=1;\n", original=b"")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-django-translations.py")),
                   str(old), "--compare-plural-rules", str(new)]
            for end, expected in [(0, [(0, 1, 2)]), (1, [(0, 1, 2), (1, 0, 0)]),
                                  (8, [(0, 1, 2), (1, 0, 0), (2, 1, 1)])]:
                result = json.loads(subprocess.check_output(cmd + ["--through-count", str(end)]))
                self.assertEqual(result["throughCount"], end)
                self.assertEqual([(r["count"], r["oldIndex"], r["newIndex"]) for r in result["witnesses"]],
                                 expected)
            for flags in ([], ["--through-count", "-1"], ["--through-count", "2", "--count", "1"]):
                rejected = subprocess.run(cmd + flags, capture_output=True)
                self.assertEqual((rejected.returncode, rejected.stdout), (2, b""))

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
