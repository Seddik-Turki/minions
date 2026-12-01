"""Evaluate installed Requires-Dist records for one target and its selected extras."""
import argparse
from importlib.metadata import distribution
import json

from packaging.markers import default_environment
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name
from packaging.version import Version


def inspect(name, extras, python_version):
    dist = distribution(name)
    target = default_environment()
    if python_version:
        release = Version(python_version)
        if len(release.release) < 2:
            raise ValueError("Target Python needs a major and minor version")
        target.update(python_full_version=str(release), python_version=f"{release.major}.{release.minor}")
    provided = {canonicalize_name(value) for value in dist.metadata.get_all("Provides-Extra", [])}
    selected = sorted({canonicalize_name(extra) for extra in extras if extra})
    for extra in selected:
        if extra not in provided:
            raise ValueError(f"{name} does not declare the requested extra {extra!r}")
    contexts = [dict(target, extra=extra) for extra in selected or [""]]
    rows = []
    for raw in dist.requires or []:
        req = Requirement(raw)
        matches = [env["extra"] for env in contexts if req.marker is None or req.marker.evaluate(env)]
        rows.append({"requirement": raw, "name": canonicalize_name(req.name),
                     "active": bool(matches), "matchingExtras": matches})
    return {"distribution": dist.metadata["Name"], "version": dist.version, "selectedExtras": selected,
            "environment": contexts[0] if len(contexts) == 1 else target,
            "activeNames": sorted({row["name"] for row in rows if row["active"]}), "rows": rows}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("distribution")
    parser.add_argument("--extra", action="append", default=[], help="repeat for multiple selected extras")
    parser.add_argument("--python-version", help="override python_version and python_full_version marker values")
    args = parser.parse_args()
    print(json.dumps(inspect(args.distribution, args.extra, args.python_version), indent=2))
