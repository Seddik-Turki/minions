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
    def invoke(self, data, *args):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "dates.csv"
            path.write_bytes(data)
            return subprocess.run([sys.executable, Path(__file__).with_name("plan-csv-date-reads.py"),
                                   path, "--date-fields", "Y", "M", "D", *args], capture_output=True)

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

    def test_inclusive_date_window(self):
        data = b"Y,M,D\n2024,2,29\n2024,3,1\n2024,2,29\n"
        for args in [("--end-date", "2024-02-29"),
                     ("--start-date", "2024-02-29", "--end-date", "2024-02-29")]:
            plan = json.loads(self.invoke(data, *args).stdout)
            self.assertEqual([data[a:b] for a,b in plan["ranges"]], [b"2024,2,29\n"]*2)
            self.assertEqual(plan["sha256"], hashlib.sha256(data).hexdigest())
        self.assertEqual(json.loads(self.invoke(data, "--start-date", "2025-01-01").stdout)["ranges"], [])
        for args in [("--start-date", "2024-04-01", "--end-date", "2024-03-01"),
                     ("--end-date", "2023-02-29")]:
            result = self.invoke(data, *args)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, b"")

    def test_daily_sizes(self):
        args = ("--daily-sizes", "--start-date", "2024-02-27", "--end-date", "2024-03-01")
        header = b"\xef\xbb\xbfY,M,D,note\r\n"
        a = b'2024,2,29,"x\r\ny"\r\n'
        b = b"2024,2,29,\xc3\xa9"
        other = b"2024,3,2,ignored\n"
        result = self.invoke(header + a + other + b, *args)
        self.assertEqual(json.loads(result.stdout), [0, 0, len(a)+len(b), 0])
        self.assertEqual(json.loads(self.invoke(header, *args).stdout), [0]*4)
        for bound in [(), ("--start-date", "2024-02-27"), ("--end-date", "2024-03-01")]:
            result = self.invoke(header, "--daily-sizes", *bound)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, b"")

    def test_daily_digests(self):
        args = ("--daily-digests", "--start-date", "2024-02-28", "--end-date", "2024-02-29")
        header = b"\xef\xbb\xbfY,M,D,note\r\n"
        a = b'2024,2,29,"x\r\ny"\n'
        b = b"2024,2,29,\xc3\xa9"
        outside = b"2024,1,1,z\r\n"
        sha = lambda data: hashlib.sha256(data).hexdigest()
        for body in [a + outside + b, outside + a + b]:
            result = self.invoke(header + body, *args)
            self.assertEqual(json.loads(result.stdout), {
                "sha256": sha(header+body), "headerSha256": sha(header), "dateFields": ["Y","M","D"],
                "startDate": "2024-02-28", "endDate": "2024-02-29", "dailySha256": [sha(b""), sha(a+b)]})
        for options in [("--daily-digests",), (*args, "--daily-sizes")]:
            result = self.invoke(header, *options)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, b"")

    def test_pin_covers_the_entire_snapshot(self):
        header = b"Y,M,D,note\r\n"
        selected = b"2024,2,29,A\n"
        other = b"2024,3,1,B\n"
        data = header + selected + other
        digest = hashlib.sha256(data).hexdigest().upper()
        bounds = ["--start-date", "2024-02-29", "--end-date", "2024-02-29"]
        for mode in [[], ["--daily-sizes"], ["--daily-digests"]]:
            args = bounds + mode
            pinned = self.invoke(data, *args, "--expect-sha256", digest)
            self.assertEqual(pinned.returncode, 0, pinned.stderr)
            self.assertEqual(pinned.stdout, self.invoke(data, *args).stdout)
            for changed in (header+other+selected, data.replace(b",B", b",C")):
                result = self.invoke(changed, *args, "--expect-sha256", digest)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")
                self.assertIn(b"SHA-256 differs", result.stderr)
        for malformed in ["", "0"*63, "x"*64, digest+"\n"]:
            result = self.invoke(data, "--expect-sha256", malformed)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, b"")
            self.assertIn(b"64-digit", result.stderr)

    def test_empty_and_invalid(self):
        self.assertEqual(json.loads(self.invoke(b"Y,M,D\n").stdout)["ranges"], [])
        for data in (b"Y,M,D\n2023,2,29\n", b"Y,M,D\n2024,1\n", b"Y,Y,M,D\n",
                     b'Y,M,D\n2024,1,"1', b"Y,M,D\n2024,1,\xff"):
            result = self.invoke(data)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, b"")
