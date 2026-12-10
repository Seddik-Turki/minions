import hashlib
import json
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile


survey = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))


class WheelPathDeltaTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        pins = {}
        for version, changed in [("1", "old"), ("2", "caf\u00e9")]:
            wheel = self.directory / f"pip-{version}-py3-none-any.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr(f"pip/vendor/{changed}.py", "")
                archive.writestr("pip/common.py", version)
                archive.writestr("docs/example.py", "")
            pins[wheel.name] = hashlib.sha256(wheel.read_bytes()).hexdigest()
        patcher = patch.dict(survey["PUBLISHED"], pins)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.packet = self.directory / "update.json"
        self.update = survey["python_path_delta"](self.directory, "1", "2")
        self.packet.write_text(json.dumps(self.update), encoding="utf-8")
        self.target = hashlib.sha256('["pip/common.py","pip/vendor/caf\u00e9.py"]\n'.encode()).hexdigest()

    def apply(self, version="1", pin=None):
        return survey["apply_python_path_delta"](self.directory, version, self.packet, pin)

    def test_reconstructs_from_base_only_with_independent_pin(self):
        self.assertEqual(self.update["add"], {"pip/vendor": ["caf\u00e9.py"]})
        self.assertEqual(self.update["remove"], {"pip/vendor": ["old.py"]})
        self.assertEqual(self.update["target"], self.target)
        (self.directory / "pip-2-py3-none-any.whl").unlink()
        self.assertEqual(self.apply(pin=self.target.upper()), ["pip/common.py", "pip/vendor/caf\u00e9.py"])

    def test_rejects_stale_base_and_inconsistent_target(self):
        with self.assertRaisesRegex(ValueError, "Base path inventory hash mismatch"):
            self.apply(version="2")
        self.packet.write_text(json.dumps(dict(self.update, target="0" * 64)), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Target path inventory hash mismatch"):
            self.apply()

    def test_external_pin_rejects_consistent_update_for_wrong_inventory(self):
        other = survey["python_path_delta"](self.directory, "1", "1")
        self.packet.write_text(json.dumps(other), encoding="utf-8")
        self.assertEqual(self.apply(), ["pip/common.py", "pip/vendor/old.py"])
        with self.assertRaisesRegex(ValueError, "independently supplied digest"):
            self.apply(pin=self.target)

    def test_rejects_duplicate_json_fields_and_repeated_paths(self):
        duplicate = '{"target":null,' + json.dumps(self.update)[1:]
        self.packet.write_text(duplicate, encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Repeated update field"):
            self.apply()
        repeated = dict(self.update, add={"pip/vendor": ["item.py", "item.py"]})
        self.packet.write_text(json.dumps(repeated), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Repeated update path"):
            self.apply()

    def test_decodes_across_byte_boundary_from_shared_paths_only(self):
        paths = [f"pip/mod{i}.py" for i in range(10)]
        inventory = self.directory / "paths.json"
        inventory.write_text(json.dumps(paths[::-1]), encoding="utf-8")
        digest_input = json.dumps(paths, separators=(",", ":")) + "\n"
        packet = {
            "beforeSha256": survey["PUBLISHED"]["pip-1-py3-none-any.whl"],
            "afterSha256": survey["PUBLISHED"]["pip-2-py3-none-any.whl"],
            "rule": "shared-pip-python-member-bytes-v1",
            "inventory": hashlib.sha256(digest_input.encode()).hexdigest(),
            "bitmap": "gQI=",  # 0x81, 0x02 select positions 0, 7 and 9.
        }
        self.packet.write_text(json.dumps(packet), encoding="utf-8")
        for wheel in self.directory.glob("*.whl"):
            wheel.unlink()
        decode = survey["decode_changed_python_bitmap"]
        self.assertEqual(decode(inventory, "1", "2", self.packet), [paths[i] for i in (0, 7, 9)])
        with self.assertRaisesRegex(ValueError, "different release pair"):
            decode(inventory, "2", "1", self.packet)
        for changes, diagnostic in [
            ({"rule": "unknown"}, "comparison rule"),
            ({"inventory": "0" * 64}, "inventory mismatch"),
            ({"bitmap": "gQ=="}, "length"),
            ({"bitmap": "gQY="}, "unused bits"),
        ]:
            with self.subTest(changes=changes):
                self.packet.write_text(json.dumps(dict(packet, **changes)), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, diagnostic):
                    decode(inventory, "1", "2", self.packet)
