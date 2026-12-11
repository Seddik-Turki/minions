import csv
import io
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class DateReadsTest(unittest.TestCase):
    def invoke(self, data):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "dates.csv"
            path.write_bytes(data)
            return subprocess.run([sys.executable, Path(__file__).with_name("plan-csv-date-reads.py"),
                                   path, "--date-fields", "Y", "M", "D"], capture_output=True)

    def test_seek_with_multiline_record_and_split_day(self):
        header = b"\xef\xbb\xbfY,M,D,note\r\n"
        records = [b'2024,2,29,"two\r\nlines"\r\n', b'2024,1,1,first\n',
                   b'2024,2,29,second\n', '2024,1,1,caf\u00e9'.encode()]
        data = header + b"".join(records)
        result = self.invoke(data)
        self.assertEqual(result.returncode, 0, result.stderr)
        plan = json.loads(result.stdout)
        self.assertEqual(plan["headerEnd"], len(header))
        self.assertEqual(plan["sha256"], hashlib.sha256(data).hexdigest())
        stream = io.BytesIO(data)
        ordered = []
        for start, end in plan["ranges"]:
            stream.seek(start)
            with io.StringIO(stream.read(end-start).decode(), newline="") as part:
                ordered.extend(csv.reader(part))
        self.assertEqual([row[-1] for row in ordered], ["first", "caf\u00e9", "two\r\nlines", "second"])

    def test_empty_and_invalid(self):
        self.assertEqual(json.loads(self.invoke(b"Y,M,D\n").stdout)["ranges"], [])
        for data in (b"Y,M,D\n2023,2,29\n", b"Y,M,D\n2024,1\n", b"Y,Y,M,D\n",
                     b'Y,M,D\n2024,1,"1', b"Y,M,D\n2024,1,\xff"):
            result = self.invoke(data)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, b"")
