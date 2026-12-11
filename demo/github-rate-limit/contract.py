"""Print the two pinned GET /rate_limit response fields used in this migration."""
import argparse
import json
from urllib.request import urlopen

REVISION = "0c949b6ae5e662b4f8bbb697f0a73bb543e400fc"
ROOT = f"https://raw.githubusercontent.com/github/rest-api-description/{REVISION}"


def field_target(properties, name):
    if name not in properties:
        return "absent"
    return properties[name]["$ref"]


def evidence(version):
    path = f"descriptions/api.github.com/api.github.com.{version}.json"
    with urlopen(f"{ROOT}/{path}", timeout=30) as response:
        spec = json.load(response)
    operation = spec["paths"]["/rate_limit"]["get"]
    schema = operation["responses"]["200"]["content"]["application/json"]["schema"]
    prefix = "#/components/schemas/"
    reference = schema["$ref"]
    if not reference.startswith(prefix):
        raise ValueError(f"Unexpected response schema for {version}")
    properties = spec["components"]["schemas"][reference[len(prefix):]]["properties"]
    core = properties["resources"]["properties"]
    return [
        f"GET /rate_limit HTTP 200, GitHub REST API {version}",
        f"Source: {ROOT}/{path}",
        f"rate: {field_target(properties, 'rate')}",
        f"resources.core: {field_target(core, 'core')}",
    ]


CALLERS = {
    "cloudfoundry": ("cloudfoundry/cli-workstation", "de490894082b947a300fc7acdbe8eebe2d647e63",
                     "install-ubuntu.sh", 461, 468),
    "gh-contributions": ("d12frosted/environment", "afc49e9dda9f9893a0f2005d9140b0e333e6c944",
                         "bin/gh-contributions", 793, 801),
}


def example_caller(name):
    repo, revision, path, first, last = CALLERS[name]
    base = f"https://raw.githubusercontent.com/{repo}/{revision}"
    with urlopen(f"{base}/{path}", timeout=30) as response:
        lines = response.read().decode("utf-8").splitlines()
    if len(lines) < last:
        raise ValueError("Pinned caller is shorter than the cited range")
    return [f"Source: {base}/{path}"] + [
        f"{number}: {lines[number - 1]}" for number in range(first, last + 1)
    ]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--example-caller", nargs="?", const="cloudfoundry", choices=CALLERS,
                        help="print the pinned consumer excerpt with original line numbers")
    selected = parser.parse_args().example_caller
    if selected:
        print("\n".join(example_caller(selected)))
    else:
        sections = [evidence(version) for version in ("2022-11-28", "2026-03-10")]
        print("\n\n".join("\n".join(lines) for lines in sections))
