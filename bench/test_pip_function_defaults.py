"""Check the release survey's argument binding and default evidence."""
from pathlib import Path
import runpy
import tempfile
import unittest
from zipfile import ZipFile


survey = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))


class FunctionDefaultsTest(unittest.TestCase):
    def test_kind_and_slot_changes_stay_with_their_function(self):
        path = "pip/_internal/main.py"
        other = "pip/_internal/other.py"
        with tempfile.TemporaryDirectory() as tmp:
            wheels = []
            for version, signature in [("1", "switch, value, /, flag=None, *, setting"), ("2", "value, /, *, flag, **extra")]:
                wheel = Path(tmp) / f"pip-{version}-test.whl"
                with ZipFile(wheel, "w") as archive:
                    archive.writestr(path, f"def review({signature}): pass")
                    archive.writestr(other, "def review(value): pass")
                wheels.append(wheel)
            report = survey["compare_function_defaults"](wheels)

        self.assertEqual(report["paired"], 2)
        self.assertEqual(report["sameLayout"], 1)
        self.assertEqual(report["parameterKindChanges"], {"positional to keyword": 1})
        self.assertEqual(report["pairsWithShiftedPositionalNames"], 1)
        self.assertEqual(report["bindingChanges"], [{
            "before": "1", "after": "2", "path": path, "function": "review",
            "kindChanges": {"flag": {"before": "positional", "after": "keyword"}},
            "positionalMoves": {"value": {"before": 2, "after": 1}},
        }])
        self.assertEqual(report["changes"], [])
        self.assertEqual(report["defaultChangesWithLayoutChanges"], [{
            "before": "1", "after": "2", "path": path, "function": "review",
            "parameters": {"flag": {"before": "None", "after": None}},
        }])
        self.assertEqual(report["lostNamedKeywords"], [{
            "before": "1", "after": "2", "path": path, "function": "review",
            "keywords": ["setting"], "variadicKeywordParameter": "extra",
        }])

    def test_additions_preserve_old_names_kinds_and_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            wheels = []
            for version, params, reordered in [
                ("1", "key, *, active", "a, b"),
                ("2", "key, *items, active, tag, fallback=None", "b, a, c"),
            ]:
                wheel = Path(tmp) / f"pip-{version}-test.whl"
                with ZipFile(wheel, "w") as archive:
                    archive.writestr("pip/_internal/example.py", f"def lookup({params}): pass\ndef other({reordered}): pass")
                wheels.append(wheel)
            report = survey["compare_function_defaults"](wheels)
        self.assertEqual(report["additionsPreservingOldLayout"], [{
            "before": "1", "after": "2", "path": "pip/_internal/example.py", "function": "lookup",
            "required": ["tag"], "optional": ["fallback"], "variadic": ["items"],
        }])

    def test_required_and_none_defaults_and_duplicate_definitions(self):
        source = b"""def repeated(a=1): pass
def repeated(a=2): pass
async def unique(x, /, y=None, *rest, z, optional=None, **extra): pass
"""
        rows = survey["module_function_defaults"](source, "fixture.py")
        self.assertEqual(set(rows), {"unique"})
        layout, defaults = rows["unique"]
        self.assertEqual(layout, (("posonly", "x"), ("positional", "y"), ("varargs", "rest"),
                                  ("keyword", "z"), ("keyword", "optional"), ("kwargs", "extra")))
        self.assertEqual(defaults, {"x": None, "y": "None", "z": None, "optional": "None"})
