import hashlib
import json
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch

contacts = runpy.run_path(str(Path(__file__).with_name("survey-source-wheel-files.py")))["sidecar_contacts"]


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
