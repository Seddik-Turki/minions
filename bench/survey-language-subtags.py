"""Count explicit replacements in a local IANA Language Subtag Registry snapshot."""
import argparse
from email.parser import Parser
from hashlib import sha256
import json
import subprocess
from pathlib import Path


def runtime_aliases(tags):
    program = """
        const fs = require('node:fs');
        const tags = JSON.parse(fs.readFileSync(0, 'utf8'));
        const aliases = tags.map(tag => [tag, Intl.getCanonicalLocales(tag)[0]]);
        console.log(JSON.stringify({node: process.version, icu: process.versions.icu,
                                    cldr: process.versions.cldr, aliases}));
    """
    output = subprocess.run(["node", "-e", program], input=json.dumps(tags), text=True,
                            capture_output=True, check=True)
    report = json.loads(output.stdout)
    aliases = report.pop("aliases")
    report["checked"] = len(aliases)
    report["changed"] = {tag: canonical for tag, canonical in aliases if tag != canonical}
    return report


def survey(raw, compare_runtime=False):
    # Split on whole separator lines. Repeated descriptions and folded comments
    # are valid registry fields and do not start a new record.
    entries = Parser().parsestr
    groups = "\n".join(raw.decode("utf-8").splitlines()).split("\n%%\n")
    examples = {("language", "iw"), ("region", "BU"), ("region", "AN"), ("language", "sh")}
    rows = []
    replaced = review = 0
    ambiguous_tags = []
    for group in groups[1:]:
        entry = entries(group)
        deprecated = entry.get("Deprecated")
        preferred = entry.get("Preferred-Value")
        if deprecated:
            if preferred:
                replaced += 1
            else:
                review += 1
                if entry["Type"] == "language":
                    ambiguous_tags.append(entry["Subtag"])
                elif entry["Type"] == "region":
                    ambiguous_tags.append("und-" + entry["Subtag"])
        if (entry["Type"], entry.get("Subtag")) in examples:
            rows.append(dict(type=entry["Type"], subtag=entry["Subtag"], deprecated=deprecated,
                             preferred=preferred, comments=entry.get_all("Comments", [])))
    result = dict(fileDate=entries(groups[0])["File-Date"], sha256=sha256(raw).hexdigest(),
                records=len(groups)-1, deprecatedWithPreferredValue=replaced,
                deprecatedWithoutPreferredValue=review, examples=rows)
    if compare_runtime:
        result["runtimeWithoutPreferredValue"] = runtime_aliases(ambiguous_tags)
        result["regionContextExamples"] = runtime_aliases(["und-SU", "hy-SU", "uk-SU", "az-SU"])["changed"]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", type=Path)
    parser.add_argument("--compare-runtime", action="store_true", help="Check deprecated language and region records without a replacement against the installed Node runtime")
    args = parser.parse_args()
    print(json.dumps(survey(args.registry.read_bytes(), args.compare_runtime), indent=2))
