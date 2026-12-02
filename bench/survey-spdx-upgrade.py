"""Compare two pinned packaging validators on identifiers from the newer release."""
import json
import subprocess
import sys
from collections import Counter


def run(version, program, inputs=None):
    result = subprocess.run(
        ["uv", "run", "--no-project", "--with", f"packaging=={version}", "python", "-c", program],
        input=json.dumps(inputs), text=True, capture_output=True,
    )
    if result.returncode:
        sys.exit(result.stderr)
    return json.loads(result.stdout)


catalog = run("26.0", """
import json
from packaging.licenses import _spdx
print(json.dumps({kind: sorted(entry['id'] for entry in entries.values())
                  for kind, entries in [('license', _spdx.LICENSES), ('exception', _spdx.EXCEPTIONS)]}))
""")
rows = [(kind, identifier) for kind, identifiers in catalog.items() for identifier in identifiers]
validator = """
import json, sys
from packaging.licenses import InvalidLicenseExpression, canonicalize_license_expression
outcomes = []
for kind, identifier in json.load(sys.stdin):
    expression = identifier if kind == 'license' else 'MIT WITH ' + identifier
    try:
        canonicalize_license_expression(expression)
    except InvalidLicenseExpression:
        outcomes.append(False)
    else:
        outcomes.append(True)
print(json.dumps(outcomes))
"""
older = run("25.0", validator, rows)
newer = run("26.0", validator, rows)
counts = Counter()
for (kind, identifier), old, new in zip(rows, older, newer, strict=True):
    counts[kind, old, new] += 1
    if old != new:
        print(f"{kind} {identifier}: {old} -> {new}")
for (kind, old, new), count in sorted(counts.items()):
    print(f"{kind} accepted by 25.0={old}, 26.0={new}: {count}")
