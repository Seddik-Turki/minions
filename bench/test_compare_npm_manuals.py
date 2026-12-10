import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest


def write_archive(path, entries):
    with tarfile.open(path, "w:gz") as archive:
        for name, data in entries:
            item = tarfile.TarInfo("package/man/" + name)
            item.size = len(data)
            archive.addfile(item, io.BytesIO(data))


class CompareManualsTest(unittest.TestCase):
    def test_partition_and_duplicate(self):
        header = b'.TH "ABC" "1" "July" "v1" ""\n'
        old = header + b"body\n"
        stamp = old.replace(b"July", b"August").replace(b"v1", b"v2")
        updates = [("stamp", stamp), ("title", stamp.replace(b"ABC", b"DEF")),
                   ("section", stamp.replace(b'"1"', b'"2"')), ("body", stamp + b"x"),
                   ("lf", old[:-1]), ("same", old), ("unknown", b".TH ABC 1\nbody\n")]
        with tempfile.TemporaryDirectory() as tmp:
            a, b = Path(tmp)/"a.tgz", Path(tmp)/"b.tgz"
            write_archive(a, [(name, old) for name, data in updates] + [("gone", old)])
            write_archive(b, updates + [("fresh", stamp)])
            command = [sys.executable, Path(__file__).with_name("compare-npm-manuals.py"), a, b]
            result = json.loads(subprocess.check_output(command))
            expected = {"dateOrSourceOnly": ["stamp"], "otherChanges": ["body","lf","section","title","unknown"],
                        "unchanged": ["same"], "added": ["fresh"], "removed": ["gone"]}
            self.assertEqual(result, {k: ["package/man/"+n for n in names] for k,names in expected.items()})
            write_archive(b, [("same", old), ("same", stamp)])
            run = subprocess.run(command, capture_output=True)
            self.assertEqual(run.returncode, 1)
            self.assertEqual(run.stdout, b"")
            self.assertIn(b"repeated manual path", run.stderr)
