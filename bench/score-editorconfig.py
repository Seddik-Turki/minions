"""Replay the fixture with the pinned EditorConfig Python core."""
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen

receipt = json.loads((Path(__file__).parent / "receipts/editorconfig-paths.json").read_text(encoding="utf-8"))
fixture = receipt["fixture"]
with TemporaryDirectory() as scratch:
    wheel = Path(scratch) / "editorconfig-0.17.1-py3-none-any.whl"
    with urlopen("https://files.pythonhosted.org/packages/96/fd/a40c621ff207f3ce8e484aa0fc8ba4eb6e3ecf52e15b42ba764b457a9550/editorconfig-0.17.1-py3-none-any.whl", timeout=30) as response:
        wheel.write_bytes(response.read())
    if hashlib.sha256(wheel.read_bytes()).hexdigest() != "1eda9c2c0db8c16dbd50111b710572a5e6de934e39772de1959d41f64fc17c82":
        raise ValueError("EditorConfig wheel checksum mismatch")
    sys.path.insert(0, str(wheel))
    from editorconfig import get_properties
    root = Path(scratch) / "project"
    for name, contents in fixture["files"].items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(contents, encoding="utf-8")
    expected = {}
    for name in fixture["paths"]:
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
        properties = get_properties(str(path))
        expected[name] = {key: properties[key] for key in fixture["keys"] if key in properties}
if "--expected" in sys.argv:
    print(json.dumps(expected))
else:
    if expected != receipt["expected"]:
        raise ValueError("Reference settings differ")
    predictions = receipt["predictions"]
    correct = sum(predictions.get(path) == settings for path, settings in expected.items())
    print(f"{len(predictions.keys() & expected.keys())}/{len(expected)} requested paths returned, {correct} complete maps correct")
    first = receipt["readFirst"]["initial"]["predictions"]
    repeat = json.loads(receipt["readFirst"]["repeat"]["answer"].strip().removeprefix("```json").removesuffix("```").strip())
    for maps in (first, repeat):
        correct = sum(maps.get(path) == settings for path, settings in expected.items())
        print(f"Read-first: {correct}/{len(expected)} complete maps correct")
