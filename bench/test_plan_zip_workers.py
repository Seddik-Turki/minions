import io
from pathlib import Path
import runpy
import unittest
import warnings
from zipfile import ZipFile

plan = runpy.run_path(str(Path(__file__).with_name("plan-zip-workers.py")))["plan"]


class ZipWorkerPlanTest(unittest.TestCase):
    def test_glob_sizes_and_ties(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            for name, size in [("d.html", 1), ("b.html", 3), ("doc/a.html", 5),
                               ("c.html", 2), ("empty.html", 0), ("x.HTML", 8),
                               ("ignored/", 0)]:
                archive.writestr(name, bytes(size))
            result = plan(archive, "*.html", 2)
            self.assertEqual(result, {"memberCount": 5, "totalBytes": 11, "assignments": [
                {"worker": 1, "bytes": 6, "members": ["doc/a.html", "d.html"]},
                {"worker": 2, "bytes": 5, "members": ["b.html", "c.html", "empty.html"]}]})
            self.assertEqual(plan(archive, "absent", 20)["assignments"], [])
            self.assertEqual(len(plan(archive, "empty.html", 20)["assignments"]), 1)

    def test_lookup_preserves_full_plan_including_idle_workers(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            for i, size in enumerate((4, 4, 2, 1, 0, 0)):
                archive.writestr(str(i), bytes(size))
            for workers, glob in ((3, "*"), (9, "*"), (2, "absent"), (2, "[45]")):
                full = plan(archive, glob, workers)["assignments"]
                by_worker = {row["worker"]: row for row in full}
                for worker in range(1, workers + 1):
                    empty = {"worker": worker, "bytes": 0, "members": []}
                    self.assertEqual(plan(archive, glob, workers, worker),
                                     by_worker.get(worker, empty))

    def test_ambiguous_member(self):
        with ZipFile(io.BytesIO(), "w") as archive, warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            archive.writestr("dup", "a")
            archive.writestr("dup", "b")
            with self.assertRaisesRegex(ValueError, "duplicate selected member: dup"):
                plan(archive, "*", 2)
