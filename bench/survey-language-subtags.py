"""Count explicit replacements in a local IANA Language Subtag Registry snapshot."""
import argparse
from email.parser import Parser
from hashlib import sha256
import json
import subprocess
from pathlib import Path


PUBLISHED_SHA256 = "8e63b8727190f7cf5749eab38213958292d08d81da84efadf252ad2186aad113"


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


def survey(raw, compare_runtime=False, published_snapshot=False):
    digest = sha256(raw).hexdigest()
    if published_snapshot and digest != PUBLISHED_SHA256:
        raise ValueError(f"snapshot digest mismatch: expected {PUBLISHED_SHA256}, got {digest}")
    # Split on whole separator lines. Repeated descriptions and folded comments
    # are valid registry fields and do not start a new record.
    entries = Parser().parsestr
    groups = "\n".join(raw.decode("utf-8").splitlines()).split("\n%%\n")
    file_date = entries(groups[0]).get("File-Date")
    if not file_date or len(groups) < 2:
        raise ValueError("expected an IANA registry with a File-Date header and records")
    examples = {("language", "iw"), ("region", "BU"), ("region", "AN"), ("language", "sh")}
    rows = []
    replaced = review = 0
    ambiguous_tags = []
    for number, group in enumerate(groups[1:], start=1):
        entry = entries(group)
        identifier = "Tag" if entry["Type"] in {"grandfathered", "redundant"} else "Subtag"
        if entry.defects or entry.get_payload() or not all(entry.get(k) for k in ("Type", identifier, "Description", "Added")):
            raise ValueError(f"incomplete or malformed registry record {number}")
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
    result = dict(fileDate=file_date, sha256=digest,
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
    parser.add_argument("--published-snapshot", action="store_true", help="Require the exact file used for the published benchmark")
    args = parser.parse_args()
    try:
        result = survey(args.registry.read_bytes(), args.compare_runtime, args.published_snapshot)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))
