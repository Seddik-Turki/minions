"""Compare public per-file Python requirements and replay a controlled mixed release."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen
from zipfile import ZipFile


PROJECTS = """numpy scipy pandas matplotlib scikit-learn astropy networkx sympy scikit-image cf-xarray
pymc seaborn pip setuptools wheel packaging requests urllib3 certifi charset-normalizer idna pytest tox
flake8 mypy sphinx twine virtualenv black click pyyaml attrs pillow jinja2 markupsafe tornado coverage six""".split()


def fetch(url, accept):
    with urlopen(Request(url, headers={"Accept": accept}), timeout=40) as response:
        return json.load(response)


def survey(name):
    project = fetch(f"https://pypi.org/pypi/{name}/json", "application/json")
    index = fetch(f"https://pypi.org/simple/{name}/", "application/vnd.pypi.simple.v1+json")
    indexed = {f["filename"]: f.get("requires-python") or None for f in index["files"]}
    releases = [files for files in project["releases"].values() if files]
    declared = {f["filename"]: f["requires_python"] or None for files in releases for f in files}
    groups = [{f["requires_python"] or None for f in files} for files in releases]
    shared = declared.keys() & indexed.keys()
    return dict(project=name, projectSerial=project["last_serial"], indexSerial=index["meta"].get("_last-serial"),
                releases=len(releases), multiFileReleases=sum(len(files)>1 for files in releases),
                files=len(declared), missingRequirement=sum(value is None for value in declared.values()),
                mixedReleases=sum(len(group)>1 for group in groups), comparedFiles=len(shared),
                differingRequirements=sum(declared[f]!=indexed[f] for f in shared),
                projectOnly=len(declared.keys()-indexed.keys()), indexOnly=len(indexed.keys()-declared.keys()))


def replay(folder):
    links = []
    for build, minimum in [(1, "3.8"), (2, "3.12")]:
        name = f"minions_fixture-1.0-{build}-py3-none-any.whl"
        info = "minions_fixture-1.0.dist-info"
        with ZipFile(folder/name, "w") as wheel:
            wheel.writestr(info+"/METADATA", f"Metadata-Version: 2.1\nName: minions-fixture\nVersion: 1.0\nRequires-Python: >={minimum}\n")
            wheel.writestr(info+"/WHEEL", f"Wheel-Version: 1.0\nBuild: {build}\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
            wheel.writestr(info+"/RECORD", "")
        links.append(f'<a href="{name}" data-requires-python="&gt;={minimum}">{name}</a>')
    page = folder/"links.html"
    page.write_text("\n".join(links), encoding="utf8")
    for target, expected in [("3.10", 1), ("3.12", 2)]:
        dest = folder/target
        subprocess.run([sys.executable, "-m", "pip", "--isolated", "--disable-pip-version-check",
                        "download", "--no-index", "--no-deps", "--only-binary", ":all:",
                        "--find-links", page.as_uri(), "--python-version", target,
                        "--dest", str(dest), "minions-fixture==1.0"], check=True, stdout=subprocess.DEVNULL)
        (selected,) = dest.glob("*.whl")
        if selected.name != f"minions_fixture-1.0-{expected}-py3-none-any.whl":
            raise ValueError(f"Unexpected selection for {target}: {selected.name}")
        print(f"Python {target}: {selected.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--survey", action="store_true", help="Fetch current PyPI metadata and print JSON")
    if parser.parse_args().survey:
        with ThreadPoolExecutor(max_workers=3) as pool:
            print(json.dumps(list(pool.map(survey, PROJECTS)), indent=2))
    else:
        with TemporaryDirectory() as directory:
            replay(Path(directory))
