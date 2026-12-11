import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile


class ReviewQueueTests(unittest.TestCase):
    def test_moved_new_repeated_and_malformed_blocks(self):
        old = "<pre>&gt;&gt;&gt; 1\n1\n</pre>"
        new = "<pre>&gt;&gt;&gt; 2\n2\n</pre>"
        malformed = "<pre>&gt;&gt;&gt;x\n</pre>"
        with TemporaryDirectory() as tmp:
            before, after = [Path(tmp) / name for name in ("before.zip", "after.zip")]
            with ZipFile(before, "w") as z:
                z.writestr("removed.html", old)
            with ZipFile(after, "w") as z:
                z.writestr("b.html", new + old)
                z.writestr("a.html", "<pre>plain</pre>" + new + malformed)
            cmd = [sys.executable, str(Path(__file__).with_name("plan-doctest-reviews.py")), str(before), str(after)]
            result = json.loads(subprocess.check_output(cmd))
            body = b">>> 2\n2\n"
            self.assertEqual(result["jobs"], [{"sha256": hashlib.sha256(body).hexdigest(), "bytes": len(body),
                                               "locations": [["a.html", 2], ["b.html", 1]]}])
            self.assertEqual(result["unparseable"], {"previous": [], "current": [["a.html", 3]]})
