"""Print the two pinned GET /rate_limit response fields used in this migration."""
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


if __name__ == "__main__":
    sections = [evidence(version) for version in ("2022-11-28", "2026-03-10")]
    print("\n\n".join("\n".join(lines) for lines in sections))
