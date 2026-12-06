import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest


def write_plural_catalog(path, translation):
    # One GNU MO entry, with both string tables immediately after the header.
    original = b"cat\0cats"
    offset = 28 + 16
    header = struct.pack("<7I", 0x950412DE, 0, 1, 28, 36, 0, 0)
    tables = struct.pack("<4I", len(original), offset, len(translation), offset + len(original) + 1)
    path.write_bytes(header + tables + original + b"\0" + translation + b"\0")


class PluralGateTest(unittest.TestCase):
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
