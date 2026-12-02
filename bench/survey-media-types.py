"""Count JSON dispatch decisions over IANA registration template identifiers."""
import argparse
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET


def survey(data):
    registry = ET.fromstring(data)
    ns = {"i": "http://www.iana.org/assignments"}
    templates = {node.text.strip().lower() for node in registry.findall(
        "i:registry/i:record/i:file[@type='template']", ns) if node.text}
    single = {name for name in templates
              if name == "application/json" or name.endswith("+json")}
    prefix = {name for name in templates if name.startswith("application/json")}
    return {
        "registryUpdated": registry.findtext("i:updated", namespaces=ns),
        "sha256": hashlib.sha256(data).hexdigest(),
        "uniqueTemplateIdentifiers": len(templates),
        "singleJsonIdentifiers": len(single),
        "missedByPrefix": len(single - prefix),
        "extraPrefixMatches": sorted(prefix - single),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", type=Path)
    args = parser.parse_args()
    print(json.dumps(survey(args.registry.read_bytes()), indent=2))
