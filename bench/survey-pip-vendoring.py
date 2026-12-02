"""Inventory pip wheel dependency declarations and bundled requests source without imports."""
import argparse
import ast
from email.parser import BytesParser
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile


def inspect_wheel(path):
    with ZipFile(path) as wheel:
        members = wheel.namelist()
        metadata_path, = [name for name in members if name.endswith(".dist-info/METADATA")]
        metadata = BytesParser().parsebytes(wheel.read(metadata_path), headersonly=True)
        if metadata["Name"].lower() != "pip":
            raise ValueError(f"expected a pip wheel: {path.name}")
        manifest = "pip/_vendor/vendor.txt"
        pins = None
        if manifest in members:
            pins = [entry for line in wheel.read(manifest).decode().splitlines()
                    if (entry := line.partition("#")[0].strip())]
        version_file = "pip/_vendor/requests/__version__.py"
        version = None
        if version_file in members:
            for node in ast.parse(wheel.read(version_file)).body:
                if (isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "__version__"
                                                         for t in node.targets)
                        and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)):
                    version = {"value": node.value.value, "line": node.lineno}
        return {
            "version": metadata["Version"],
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "requiresDist": metadata.get_all("Requires-Dist", []),
            "vendoredPythonFiles": sum(name.startswith("pip/_vendor/") and name.endswith(".py")
                                       for name in members),
            "requestsSource": "pip/_vendor/requests/__init__.py" in members,
            "requestsVersionAssignment": version,
            "requestsPins": None if pins is None else
                [entry for entry in pins if entry.lower().startswith("requests==")],
        }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    wheels = sorted(parser.parse_args().directory.glob("pip-*.whl"))
    if not wheels:
        parser.error("no pip wheels in directory")
    print(json.dumps([inspect_wheel(wheel) for wheel in wheels], indent=2))
