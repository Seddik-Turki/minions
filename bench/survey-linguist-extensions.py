"""Count ambiguous extension declarations in GitHub Linguist v8.0.0 (PyYAML 6.0.2)."""
import argparse
from collections import defaultdict
from hashlib import sha256
from pathlib import Path
import yaml

DIGEST = "dbec4175ef33c2ec3de3a9bd734f7f512c4bbfc32736158ef7430a5a0de03b6b"


def survey(path):
    raw = path.read_bytes()
    if sha256(raw).hexdigest() != DIGEST:
        raise ValueError("Expected the pinned Linguist v8.0.0 languages.yml")
    catalog = yaml.safe_load(raw)
    extensions = defaultdict(set)
    for language, properties in catalog.items():
        for extension in properties.get("extensions", []):
            extensions[extension].add(language)
    print(f"{len(catalog)} language entries, {len(extensions)} distinct extension strings, "
          f"{sum(len(names) > 1 for names in extensions.values())} shared by multiple entries")
    for extension in [".h", ".m", ".rs", ".py"]:
        print(extension + " | " + " | ".join(sorted(extensions[extension])))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    survey(parser.parse_args().catalog)
