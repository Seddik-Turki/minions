import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

from compare import archive_sha256, selections, compare


class PipPlansTest(unittest.TestCase):
    def test_real_offline_resolution(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            wheels = {}
            for name, version, requires in [("example_leaf", "1", ""), ("example_leaf", "2", ""),
                                            ("example_app", "1", "Requires-Dist: example-leaf>=1\n")]:
                dist = f"{name}-{version}.dist-info"
                wheel = root / f"{name}-{version}-py3-none-any.whl"
                with zipfile.ZipFile(wheel, "w") as archive:
                    archive.writestr(f"{dist}/METADATA",
                                     f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n{requires}")
                    archive.writestr(f"{dist}/WHEEL", "Wheel-Version: 1.0\nGenerator: fixture\n"
                                     "Root-Is-Purelib: true\nTag: py3-none-any\n")
                    archive.writestr(f"{dist}/RECORD", "")
                wheels[name, version] = wheel

            plans = []
            for index, args in enumerate([["example-app"], ["example-app", str(wheels["example_leaf", "1"])] ]):
                report = root / f"plan-{index}.json"
                subprocess.run([sys.executable, "-m", "pip", "--isolated", "--disable-pip-version-check",
                                "install", "--dry-run", "--ignore-installed", "--no-index", "--no-cache-dir",
                                "--find-links", str(root), "--report", str(report), *args],
                               check=True, capture_output=True)
                plans.append(selections(report))
            changes = compare(*plans)
            self.assertEqual(len(changes), 1)
            leaf, = changes
            self.assertEqual(leaf["name"], "example-leaf")
            self.assertEqual(leaf["before"], dict(version="2", requested=False, directURL=False,
                                                  yanked=False, requestedExtras=[]))
            self.assertEqual(leaf["after"], dict(version="1", requested=True, directURL=True,
                                                 yanked=False, requestedExtras=[]))
            self.assertNotIn(str(root), json.dumps(changes))
            self.assertEqual(compare(plans[0], plans[0]), [])

            # Replace the local wheel at the same path while retaining its package metadata.
            wheel = wheels["example_leaf", "1"]
            previous_digest = hashlib.sha256(wheel.read_bytes()).hexdigest()
            with zipfile.ZipFile(wheel, "a") as archive:
                archive.writestr("example_leaf/data.txt", "different contents")
            third = root / "rebuilt.json"
            subprocess.run([sys.executable, "-m", "pip", "--isolated", "--disable-pip-version-check",
                            "install", "--dry-run", "--ignore-installed", "--no-index", "--no-cache-dir",
                            "--find-links", str(root), "--report", str(third), "example-app", str(wheel)],
                           check=True, capture_output=True)
            self.assertEqual(compare(plans[1], selections(third)), [])
            change, = compare(selections(report, with_sha256=True), selections(third, with_sha256=True))
            self.assertEqual(change["name"], "example-leaf")
            self.assertEqual(change["before"]["archiveSHA256"], previous_digest)
            self.assertEqual(change["after"]["archiveSHA256"], hashlib.sha256(wheel.read_bytes()).hexdigest())
            self.assertNotEqual(change["before"]["archiveSHA256"], change["after"]["archiveSHA256"])
            self.assertNotIn(str(root), json.dumps(change))

    def test_requires_python_is_opt_in(self):
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder) / "plan.json"
            metadata = {"name": "example", "version": "1"}
            item = {"metadata": metadata, "requested": True, "is_direct": False, "is_yanked": False}

            def snapshot(**options):
                report.write_text(json.dumps({"version": "1", "install": [item]}), encoding="utf-8")
                return selections(report, **options)

            default = snapshot()
            missing = snapshot(with_requires_python=True)
            metadata["requires_python"] = ">=3.9,!=3.10.*"
            self.assertEqual(compare(default, snapshot()), [])
            change, = compare(missing, snapshot(with_requires_python=True))
            self.assertIsNone(change["before"]["requiresPython"])
            self.assertEqual(change["after"]["requiresPython"], ">=3.9,!=3.10.*")
            metadata["requires_python"] = ["invalid"]
            with self.assertRaisesRegex(ValueError, "Invalid Requires-Python"):
                snapshot(with_requires_python=True)

    def test_archive_hash_formats(self):
        def extract(archive):
            return archive_sha256({"download_info": {"archive_info": archive}}, 0)

        digest = "A1" * 32
        self.assertEqual(extract({"hash": "sha256=" + digest}), digest.lower())
        self.assertIsNone(extract({}))
        self.assertIsNone(extract({"hashes": {"sha512": "ab" * 64}}))
        with self.assertRaisesRegex(ValueError, "Invalid SHA-256 digest"):
            extract({"hashes": {"sha256": "unusable"}})


if __name__ == "__main__":
    unittest.main()
