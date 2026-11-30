"""Check published Windows x64 wheels for two CPython 3.13 ABIs using pip."""
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

for project in ("numpy", "pandas"):
    for abi in ("cp313", "cp313t"):
        with TemporaryDirectory() as dest:
            result = subprocess.run([
                sys.executable, "-m", "pip", "--isolated", "--disable-pip-version-check",
                "download", "--index-url", "https://pypi.org/simple",
                "--only-binary=:all:", "--no-deps", "--platform", "win_amd64",
                "--implementation", "cp", "--python-version", "3.13", "--abi", abi,
                "--dest", dest, project + "==2.2.3",
            ], capture_output=True, text=True)
            wheels = sorted(p.name for p in Path(dest).glob("*.whl"))
            if project == "pandas" and abi == "cp313t":
                # Treat only a definitive resolver miss as the expected negative.
                if (result.returncode != 1 or wheels
                    or "No matching distribution found for pandas==2.2.3" not in result.stderr
                    or "WARNING:" in result.stderr):
                    raise RuntimeError(result.stdout + result.stderr)
                print(project, abi, "no matching distribution")
            else:
                expected = f"{project}-2.2.3-cp313-{abi}-win_amd64.whl"
                if result.returncode or wheels != [expected]:
                    raise RuntimeError(result.stdout + result.stderr)
                print(project, abi, expected)
