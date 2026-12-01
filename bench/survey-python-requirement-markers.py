"""Evaluate installed Requires-Dist records for one explicit target and extra."""
import argparse
from importlib.metadata import distribution
import json

from packaging.markers import default_environment
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name
from packaging.version import Version


def inspect(name, extra, python_version):
    dist = distribution(name)
    target = default_environment()
    if python_version:
        release = Version(python_version)
        if len(release.release) < 2:
            raise ValueError("Target Python needs a major and minor version")
        target.update(python_full_version=str(release), python_version=f"{release.major}.{release.minor}")
    provided = {canonicalize_name(value) for value in dist.metadata.get_all("Provides-Extra", [])}
    if extra and canonicalize_name(extra) not in provided:
        raise ValueError(f"{name} does not declare the requested extra {extra!r}")
    target["extra"] = canonicalize_name(extra) if extra else ""
    rows = []
    for raw in dist.requires or []:
        req = Requirement(raw)
        rows.append({"requirement": raw, "name": canonicalize_name(req.name),
                     "active": req.marker is None or req.marker.evaluate(target)})
    return {"distribution": dist.metadata["Name"], "version": dist.version, "environment": target,
            "activeNames": sorted({row["name"] for row in rows if row["active"]}), "rows": rows}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("distribution")
    parser.add_argument("--extra", default="")
    parser.add_argument("--python-version", help="override python_version and python_full_version marker values")
    args = parser.parse_args()
    print(json.dumps(inspect(args.distribution, args.extra, args.python_version), indent=2))
