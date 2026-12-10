import hashlib
import json
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch

survey = runpy.run_path(str(Path(__file__).with_name("survey-source-wheel-files.py")))
contacts = survey["sidecar_contacts"]


class SidecarContactTests(unittest.TestCase):
    def test_verifies_decoded_metadata_and_never_fetches_wheel(self):
        raw = b"Author: Example team\nMaintainer-email: A <a@example.org>, B <b@example.org>\n\n"
        digest = hashlib.sha256(raw).hexdigest()
        name = "demo-1.0-py3-none-any.whl"
        wheel = {"filename": name, "core-metadata": {"sha256": digest},
                 "url": "https://files.example/" + name, "hashes": {"sha256": "f" * 64}}
        for meta, payload, error in (({"sha256": digest}, raw, None),
                                     ({"sha256": digest}, raw + b"x", "digest mismatch"),
                                     (True, raw, "No metadata SHA-256")):
            wheel["core-metadata"] = meta
            index = json.dumps({"files": [dict(wheel, filename=name.replace("1.0", "1.0.1")), wheel]})
            fetch = Mock(side_effect=[index.encode(), payload])
            with patch.dict(contacts.__globals__, fetch=fetch):
                if error:
                    with self.assertRaisesRegex(ValueError, error):
                        contacts("demo", "1.0")
                else:
                    result = contacts("demo", "1.0")
                    self.assertEqual(result["metadataSha256"], digest)
                    self.assertEqual(result["author"]["nameField"], "Example team")
                    self.assertEqual(len(result["maintainer"]["mailboxes"]), 2)
                urls = [call.args[0].full_url for call in fetch.call_args_list]
                expected = ["https://pypi.org/simple/demo/"]
                if isinstance(meta, dict):
                    expected.append(wheel["url"] + ".metadata")
                self.assertEqual(urls, expected)

    def test_dependency_lookup_selects_exact_build_and_keeps_markers(self):
        lookup = survey["wheel_dependencies"]
        filename = "some_pkg-1.0-cp312-cp312-win_amd64.whl"
        raw = b'Name: some-pkg\nVersion: 1.0\nRequires-Dist: a; sys_platform == "win32"\nRequires-Dist: b\n'
        wheel = {"filename": filename, "url": "https://files.example/" + filename,
                 "hashes": {"sha256": "a" * 64}, "core-metadata": {"sha256": hashlib.sha256(raw).hexdigest()}}
        other = dict(wheel, filename=filename.replace("win_amd64", "linux_x86_64"))
        for entries in ([other, wheel], [other], [wheel, wheel]):
            fetch = Mock(side_effect=[json.dumps({"files": entries}).encode(), raw])
            with patch.dict(lookup.__globals__, fetch=fetch):
                if entries == [other, wheel]:
                    result = lookup(filename)
                    self.assertEqual(result["requiresDist"], ['a; sys_platform == "win32"', 'b'])
                    self.assertEqual(result["filename"], filename)
                    self.assertEqual(fetch.call_args.args[0].full_url, wheel["url"] + ".metadata")
                else:
                    with self.assertRaisesRegex(ValueError, "Expected one listing"):
                        lookup(filename)
                    self.assertEqual(fetch.call_count, 1)
                self.assertEqual(fetch.call_args_list[0].args[0].full_url, "https://pypi.org/simple/some-pkg/")

    def test_release_packet_reuses_digests_and_identical_ordered_declarations(self):
        lookup = survey["release_dependencies"]
        names = [f"some_pkg-1.0-py3-none-{tag}.whl" for tag in ("a", "b", "c", "d")]
        first = b"Requires-Dist: z\nRequires-Dist: a\nRequires-Dist: a\n"
        raws = [first, first, b"Author: X\n" + first, b"Requires-Dist: a\nRequires-Dist: z\n"]
        wheels = [{"filename": n, "url": n, "core-metadata": {"sha256": hashlib.sha256(r).hexdigest()}}
                  for n, r in zip(names, raws)]
        index = json.dumps({"files": [dict(wheels[0], filename=names[0].replace("1.0", "1.0.1")),
                                      *reversed(wheels)]}).encode()
        fetch = Mock(side_effect=[index, first, raws[2], raws[3]])
        with patch.dict(lookup.__globals__, fetch=fetch):
            table, rows = lookup("Some.Pkg", "1.0")
        self.assertEqual(table, [("z", "a", "a"), ("a", "z")])
        self.assertEqual(rows, [[n, i] for n, i in zip(names, (0, 0, 0, 1))])
        self.assertEqual(fetch.call_count, 4)
        for entries, message in (([], "No wheels"), ([wheels[0]] * 2, "Duplicate wheel listing")):
            with patch.dict(lookup.__globals__, fetch=Mock(return_value=json.dumps({"files": entries}).encode())):
                with self.assertRaisesRegex(ValueError, message):
                    lookup("some-pkg", "1.0")
