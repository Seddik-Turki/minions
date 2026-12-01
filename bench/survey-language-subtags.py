"""Count explicit replacements in a local IANA Language Subtag Registry snapshot."""
import argparse
from email.parser import Parser
from hashlib import sha256
import json
from pathlib import Path


def survey(raw):
    # Split on whole separator lines. Repeated descriptions and folded comments
    # are valid registry fields and do not start a new record.
    entries = Parser().parsestr
    groups = "\n".join(raw.decode("utf-8").splitlines()).split("\n%%\n")
    examples = {("language", "iw"), ("region", "BU"), ("region", "AN"), ("language", "sh")}
    rows = []
    replaced = review = 0
    for group in groups[1:]:
        entry = entries(group)
        deprecated = entry.get("Deprecated")
        preferred = entry.get("Preferred-Value")
        if deprecated:
            if preferred:
                replaced += 1
            else:
                review += 1
        if (entry["Type"], entry.get("Subtag")) in examples:
            rows.append(dict(type=entry["Type"], subtag=entry["Subtag"], deprecated=deprecated,
                             preferred=preferred, comments=entry.get_all("Comments", [])))
    return dict(fileDate=entries(groups[0])["File-Date"], sha256=sha256(raw).hexdigest(),
                records=len(groups)-1, deprecatedWithPreferredValue=replaced,
                deprecatedWithoutPreferredValue=review, examples=rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", type=Path)
    print(json.dumps(survey(parser.parse_args().registry.read_bytes()), indent=2))
