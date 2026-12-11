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

    def test_partial_history_requires_prior_body_and_accepted_digest(self):
        with TemporaryDirectory() as tmp:
            before, after, history = [Path(tmp) / name for name in ("before.zip", "after.zip", "history.json")]
            texts = [f">>> {n}\n{n}\n" for n in (1, 2, 3)]
            keys = [hashlib.sha256(t.encode()).hexdigest() for t in texts]
            for archive, blocks in [(before, texts[:2]), (after, texts)]:
                with ZipFile(archive, "w") as z:
                    z.writestr("a.html", "".join(f"<pre>{t}</pre>" for t in blocks))
            cmd = [sys.executable, str(Path(__file__).with_name("plan-doctest-reviews.py")),
                   str(before), str(after), "--accepted-digests", str(history)]
            for entries, wanted in [([], keys), ([keys[0].upper(), keys[0], keys[2]], keys[1:])]:
                history.write_text(json.dumps(entries), encoding="utf-8-sig")
                self.assertEqual([j["sha256"] for j in json.loads(subprocess.check_output(cmd))["jobs"]], wanted)
            for invalid in [None, {}, ["0" * 63], [True]]:
                history.write_text(json.dumps(invalid), encoding="utf8")
                result = subprocess.run(cmd, capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (1, b""))

    def test_command_matches_keep_conflicting_expectations_and_all_locations(self):
        with TemporaryDirectory() as tmp:
            before, after = [Path(tmp) / name for name in ("before.zip", "after.zip")]
            base = "<pre>setup\n>>> f()\n1\n</pre>"
            with ZipFile(before, "w") as z:
                z.writestr("a.html", base + base.replace("1", "2"))
                z.writestr("b.html", base)
            with ZipFile(after, "w") as z:
                z.writestr("a.html", base.replace("setup", "new setup") + "<pre>>>> g()\n2\n</pre>")
            cmd = [sys.executable, str(Path(__file__).with_name("plan-doctest-reviews.py")), str(before), str(after)]
            original = json.loads(subprocess.check_output(cmd))
            report = json.loads(subprocess.check_output(cmd + ["--compare-commands"]))
            matches, none = [job.pop("priorCommandMatches") for job in report["jobs"]]
            self.assertEqual(original, report)
            self.assertEqual(none, [])
            self.assertEqual([(m["expectedOutputMatches"], m["locations"]) for m in matches],
                             [(True, [["a.html", 1], ["b.html", 1]]), (False, [["a.html", 2]])])
