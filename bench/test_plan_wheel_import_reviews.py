import io
from pathlib import Path
import runpy
import unittest
from zipfile import ZipFile

plan = runpy.run_path(str(Path(__file__).with_name("plan-wheel-import-reviews.py")))["plan"]


def wheel(members):
    stream = io.BytesIO()
    with ZipFile(stream, "w") as archive:
        for name, data in members.items():
            archive.writestr(name, data)
    return stream


class WheelReviewTests(unittest.TestCase):
    def test_added_and_removed_targets_with_cycle(self):
        old = {"p/a.py":"from .b import x", "p/b.py":"from .a import y\nfrom .c import z"}
        new = {**old, "p/c.py":"z = 2"}
        for before, after in ((old, new), (new, old)):
            direct = plan(wheel(before), wheel(after), "p")
            self.assertEqual(direct["affectedImporters"], ["p/b.py"])
            self.assertEqual(direct["addedOrModified"], sorted(after.keys() - before.keys()))
            self.assertEqual(direct["removed"], sorted(before.keys() - after.keys()))
            self.assertEqual(plan(wheel(before), wheel(after), "p", True)["affectedImporters"], ["p/a.py", "p/b.py"])

    def test_bad_source(self):
        with self.assertRaisesRegex(ValueError, "p/bad.py"):
            plan(wheel({}), wheel({"p/bad.py":"from ("}), "p")
