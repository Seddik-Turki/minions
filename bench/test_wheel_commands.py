"""Check declared wheel commands against Python's distribution metadata reader."""
from importlib.metadata import Distribution
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


class WheelCommandsTest(unittest.TestCase):
    def test_other_groups_do_not_contribute_console_commands(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            metadata = root / "demo-1.dist-info"
            metadata.mkdir()
            wheels = []
            expected = []
            for name, target in (("before", "old"), ("after", "new")):
                entries = metadata / "entry_points.txt"
                entries.write_text(f"[DEFAULT]\nplugin = plugin:{target}\n"
                                   f"[console_scripts]\nRun = demo:{target}\nrun = demo:keep\n"
                                   "[gui_scripts]\nWindow = demo:gui\n", encoding="utf8")
                commands = Distribution.at(metadata).entry_points.select(group="console_scripts")
                expected.append({entry.name: entry.value for entry in commands})
                wheel = root / f"{name}.whl"
                with ZipFile(wheel, "w") as archive:
                    archive.write(entries, "demo-1.dist-info/entry_points.txt")
                wheels.append(wheel)
            script = Path(__file__).with_name("survey-pip-vendoring.py")
            rows = json.loads(subprocess.check_output(
                [sys.executable, script, wheels[0], "--compare-permissions", wheels[1]]))
            self.assertEqual([row["consoleScriptTargets"] for row in rows], expected)
            self.assertEqual(rows[1]["sharedCommandTargetChanges"],
                             [{"command": "Run", "before": "demo:old", "after": "demo:new"}])
