"""Replay NumPy reshape call diagnostics with mypy 1.13.0 against NumPy 2.0.2 or 2.1.3."""
from importlib.metadata import version
import json
from pathlib import Path
import re
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
import warnings


CASES = {
    "missing_shape": "np.reshape([1])",
    "both_shapes": "np.reshape([1], shape=(1,), newshape=(1,))",
    "shape": "np.reshape([1], shape=(1,))",
    "legacy_keyword": "np.reshape([1], newshape=(1,))",
    "positional_shape": "np.reshape([1], (1,))",
    "invalid_order": "np.reshape([1], (1,), order=123)",
}


def compare():
    if version("mypy") != "1.13.0" or version("numpy") not in {"2.0.2", "2.1.3"}:
        raise ValueError("Use mypy 1.13.0 with NumPy 2.0.2 or 2.1.3")
    with TemporaryDirectory() as scratch:
        root = Path(scratch)
        sample = root / "calls.py"
        lines = ["import numpy as np"]
        call_lines = {}
        for name, expression in CASES.items():
            lines.extend([f"def {name}() -> object:", f"    return {expression}"])
            call_lines[len(lines)] = name
        sample.write_text("\n".join(lines) + "\n", encoding="utf-8")
        (root / "mypy.ini").write_text("[mypy]\n", encoding="utf-8")
        check = subprocess.run([sys.executable, "-I", "-m", "mypy", "--strict",
                                "--config-file", "mypy.ini", "--no-pretty", "--no-color-output",
                                "--no-error-summary", sample.name], cwd=root, capture_output=True, text=True)
        rejected = set()
        for line in check.stdout.splitlines():
            if ": note:" in line:
                continue
            match = re.match(r"^calls\.py:(\d+): error:", line)
            if not match or int(match[1]) not in call_lines:
                raise RuntimeError(line)
            rejected.add(call_lines[int(match[1])])
        if check.returncode != int(bool(rejected)) or check.stderr:
            raise RuntimeError(check.stderr or check.stdout)
        calls = runpy.run_path(str(sample))
        results = {}
        for name in CASES:
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter("always")
                try:
                    value = calls[name]().tolist()
                except TypeError as exc:
                    value = {"TypeError": str(exc)}
            results[name] = {"mypy": "rejected" if name in rejected else "accepted",
                             "runtime": value, "warnings": [w.category.__name__ for w in caught]}
        return results


if __name__ == "__main__":
    print(json.dumps(compare(), indent=2))
