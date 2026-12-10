import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest


class NodeScriptInputsTest(unittest.TestCase):
    def test_checks_targets_relative_to_each_manifest(self):
        manifest = {"scripts": {"ok": "node ./tool.mjs", "lost": "node test.cjs",
                                "compound": "node tool.mjs && npm test", "flag": "node --version"}}
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "fixture.tar"
            with tarfile.open(archive, "w") as tar:
                for path, body in [("package/package.json", manifest),
                                   ("package/node_modules/inner/package.json", {"scripts": {"x": "node tool.mjs"}}),
                                   ("package/tool.mjs", "")]:
                    data = json.dumps(body).encode()
                    info = tarfile.TarInfo(path)
                    info.size = len(data)
                    tar.addfile(info, io.BytesIO(data))
            cli = [sys.executable, str(Path(__file__).with_name("check-npm-script-files.py")), str(archive)]
            result = json.loads(subprocess.check_output(cli))
            self.assertEqual(result["counts"], {"scripts": 5, "checked": 3, "present": 1, "outsideGrammar": 2})
            self.assertEqual({row["target"] for row in result["missingRegularFiles"]},
                             {"package/test.cjs", "package/node_modules/inner/tool.mjs"})
            rejected = subprocess.run(cli + ["--expect-archive-sha256", "0" * 64], capture_output=True)
            self.assertEqual(rejected.returncode, 1)
            self.assertEqual(rejected.stdout, b"")
