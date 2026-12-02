"""Report repeated decoded member names in the JSONTestSuite valid parsing fixtures."""
from collections import Counter
from hashlib import file_digest
import json
from pathlib import Path
import sys
from zipfile import ZipFile


def survey(archive):
    with archive.open("rb") as stream:
        if file_digest(stream, "sha256").hexdigest() != "5b205e1f9533123411e794f1f052cf50df8e723a855f629a07f777f472af53d8":
            raise ValueError("unexpected archive digest")
    result = {"files": 0, "objects": 0, "duplicates": []}
    encoding = {"files": 0, "invalid_utf8": 0, "parsed_after_replacement": []}
    result["encoding_survey"] = encoding
    root_types = Counter()
    with ZipFile(archive) as source:
        for entry in sorted(source.namelist()):
            name = Path(entry).name
            if "/test_parsing/" not in entry or not name.endswith(".json"):
                continue
            raw = source.read(entry)
            encoding["files"] += 1
            try:
                raw.decode("utf-8")
            except UnicodeDecodeError:
                encoding["invalid_utf8"] += 1
                try:
                    json.loads(raw.decode("utf-8", errors="replace"))
                except json.JSONDecodeError:
                    pass
                else:
                    encoding["parsed_after_replacement"].append(name)
            if not name.startswith("y_"):
                continue
            result["files"] += 1

            def record_pairs(pairs):
                result["objects"] += 1
                for key, count in Counter(key for key, _ in pairs).items():
                    if count > 1:
                        result["duplicates"].append({"fixture": name, "key": key, "occurrences": count})
                return dict(pairs)

            root = json.loads(raw, object_pairs_hook=record_pairs)
            kind = {dict: "object", list: "array", str: "string", bool: "boolean",
                    type(None): "null", int: "number", float: "number"}[type(root)]
            root_types[kind] += 1
    result["root_types"] = dict(sorted(root_types.items()))
    return result


if __name__ == "__main__":
    print(json.dumps(survey(Path(sys.argv[1])), indent=2))
