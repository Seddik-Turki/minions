"""Replay five resolver choices against a disposable offline Python package index."""
from html import escape
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

releases = [("1.8", ">=3.9", False), ("1.9", ">=3.9", True),
            ("2.0", ">=3.13", False), ("2.1rc1", ">=3.12", False)]
cases = [("A", "3.12", ">=1.8", False, "1.8"), ("B", "3.13", ">=1.8", False, "2.0"),
         ("C", "3.12", "==1.9", False, "1.9"), ("D", "3.12", "==1.*", False, "1.8"),
         ("E", "3.12", ">=1.8", True, "2.1rc1")]

with TemporaryDirectory() as tmp:
    root = Path(tmp)
    project = root / "simple" / "demo-picker"
    project.mkdir(parents=True)
    links = []
    for version, requires, yanked in releases:
        wheel = project / f"demo_picker-{version}-py3-none-any.whl"
        dist = f"demo_picker-{version}.dist-info"
        with ZipFile(wheel, "w") as archive:
            archive.writestr(f"{dist}/METADATA", f"Metadata-Version: 2.1\nName: demo-picker\nVersion: {version}\nRequires-Python: {requires}\n")
            archive.writestr(f"{dist}/WHEEL", "Wheel-Version: 1.0\nGenerator: fixture\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
            archive.writestr(f"{dist}/RECORD", "")
        attrs = ' data-yanked="packaging error"' if yanked else ""
        links.append(f'<a href="{wheel.name}" data-requires-python="{escape(requires)}"{attrs}>{wheel.name}</a>')
    (project / "index.html").write_text("\n".join(links), encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("PIP_")}
    env["PIP_CONFIG_FILE"] = os.devnull
    rows = []
    for label, python, spec, pre, expected in cases:
        report = root / "report.json"
        args = [sys.executable, "-m", "pip", "--disable-pip-version-check", "--no-cache-dir", "install",
                "--dry-run", "--ignore-installed", "--no-deps", "--only-binary=:all:", "--python-version", python,
                "--index-url", (root / "simple").as_uri() + "/", "--report", str(report)]
        if pre:
            args.append("--pre")
        run = subprocess.run([*args, "demo-picker" + spec], check=True, env=env, capture_output=True, text=True)
        [chosen] = json.loads(report.read_text(encoding="utf-8"))["install"]
        version = chosen["metadata"]["version"]
        assert version == expected, (label, version, expected)
        warned = "is a yanked version" in run.stderr
        assert chosen["is_yanked"] == warned == (label == "C")
        rows.append(f"{label}: demo-picker{spec}, Python {python}, selected {version}, yanked={warned}")
        if warned:
            reason = next(line for line in run.stderr.splitlines() if line.startswith("Reason for being yanked:"))
            assert reason == "Reason for being yanked: packaging error"
            rows.append(reason)

    receipt = Path(__file__).parent / "receipts/pip-selection.json"
    recorded = json.loads(receipt.read_text(encoding="utf-8"))["explanationTrial"]
    assert rows == recorded["rows"].splitlines()
    print(recorded["modeLine"])
    print("\n".join(rows))
