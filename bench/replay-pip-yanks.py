"""Replay pip's selection of yanked wheels with an isolated file-only index."""
import argparse
from importlib.metadata import version as installed_version
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.request import urlopen
import zipfile


PROJECTS = "numpy scipy pandas matplotlib scikit-learn astropy networkx sympy scikit-image cf-xarray pymc seaborn".split()


def survey(project):
    url = f"https://pypi.org/pypi/{project}/json"
    with urlopen(url, timeout=30) as response:
        data = json.load(response)
    groups = {v: files for v, files in data["releases"].items() if files}
    fully, mixed = [], []
    for release, files in groups.items():
        flags = [f["yanked"] for f in files]
        if not all(isinstance(flag, bool) for flag in flags):
            raise ValueError(f"Missing yank flag in {project} {release}")
        if all(flags):
            fully.append(dict(version=release, files=len(files), hasReason=any(f["yanked_reason"] for f in files)))
        elif any(flags):
            mixed.append(release)
    return dict(project=project, url=url, lastSerial=data["last_serial"], nonemptyReleases=len(groups),
                files=sum(map(len, groups.values())), fullyYanked=fully, mixed=mixed)


def replay(directory):
    print("pip", installed_version("pip"))
    links = []
    for version, attribute in [("1.0", ""), ("2.0", ' data-yanked=""')]:
        name = f"minions_fixture-{version}-py3-none-any.whl"
        info = f"minions_fixture-{version}.dist-info"
        with zipfile.ZipFile(directory / name, "w") as wheel:
            wheel.writestr(info + "/METADATA", f"Metadata-Version: 2.1\nName: minions-fixture\nVersion: {version}\n")
            wheel.writestr(info + "/WHEEL", "Wheel-Version: 1.0\nGenerator: minions\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
            wheel.writestr(info + "/RECORD", "")
        links.append(f'<a href="{name}"{attribute}>{name}</a>')
    page = directory / "links.html"
    page.write_text("\n".join(links), encoding="utf8")
    for suffix, expected in [("", "1.0"), ("==2.0", "2.0"), ("==2.0.0", "2.0"), ("===2.0", "2.0"), ("==2.0,<3", "2.0"), ("==2.*", None), (">=2", None)]:
        report = directory / "report.json"
        report.unlink(missing_ok=True)
        cmd = [sys.executable, "-m", "pip", "--isolated", "--disable-pip-version-check",
               "install", "--dry-run", "--ignore-installed", "--no-index", "--no-deps",
               "--find-links", page.as_uri(), "--report", str(report), "minions-fixture" + suffix]
        run = subprocess.run(cmd, capture_output=True, text=True)
        if run.returncode == 0:
            selected, = json.loads(report.read_bytes())["install"]
            actual = selected["metadata"]["version"]
        elif run.returncode == 1 and "No matching distribution found" in run.stderr:
            actual = None
        else:
            raise RuntimeError(run.stderr)
        if actual != expected:
            raise ValueError(f"{suffix}: expected {expected}, got {actual}")
        print(f"minions-fixture{suffix}: {actual or 'no matching distribution'}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--survey", action="store_true", help="Fetch current project metadata instead of running the offline replay")
    if parser.parse_args().survey:
        print(json.dumps([survey(project) for project in PROJECTS], indent=2))
    else:
        with tempfile.TemporaryDirectory() as temp:
            replay(Path(temp))
