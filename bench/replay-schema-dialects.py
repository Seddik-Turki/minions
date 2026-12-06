"""Replay selected local JSON Schema conformance fixtures under two dialects."""
import argparse
import hashlib
from io import BytesIO
from importlib.metadata import version
import json
from pathlib import Path
from zipfile import ZipFile

REVISION = "3fd78f0414f164251f040e7aa9c0b386ebc06971"
ARCHIVE_SHA256 = "c45536dc8df1f1e7c6081e742e0b80b60274d0eae39b6cf2ca9901431c3729f7"
FILES = ("type", "properties", "required", "enum", "const", "anyOf", "allOf",
         "oneOf", "not", "items", "contains", "patternProperties", "additionalProperties")


def pinned_archive(path):
    contents = path.read_bytes()
    if hashlib.sha256(contents).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("Expected pinned JSON-Schema-Test-Suite archive")
    return ZipFile(BytesIO(contents))


def lookup_case(path, dialect, filename, group_index, test_index, show_expected):
    if Path(filename).name != filename or "/" in filename or "\\" in filename or not filename.endswith(".json"):
        raise ValueError("Expected a top-level suite JSON filename")
    if not dialect or not all(c.isalnum() or c == "-" for c in dialect):
        raise ValueError("Invalid suite dialect")
    group_index, test_index = int(group_index), int(test_index)
    if min(group_index, test_index) < 0:
        raise ValueError("Group and test indices must be zero or greater")
    with pinned_archive(path) as archive:
        member = f"JSON-Schema-Test-Suite-{REVISION}/tests/{dialect}/{filename}"
        if member not in archive.namelist():
            raise ValueError(f"No suite file {dialect}/{filename}")
        groups = json.loads(archive.read(member))
    if group_index >= len(groups):
        raise ValueError(f"Group index {group_index} outside {filename}")
    group = groups[group_index]
    if test_index >= len(group["tests"]):
        raise ValueError(f"Test index {test_index} outside group {group_index}")
    case = group["tests"][test_index]
    result = dict(revision=REVISION, dialect=dialect, file=filename, groupIndex=group_index,
                  testIndex=test_index, schema=group["schema"], data=case["data"])
    if show_expected:
        result["expectedValid"] = case["valid"]
    return result


def lookup_remote(path, reference):
    base = "http://localhost:1234/"
    document, _, fragment = reference.partition("#")
    if not document.startswith(base):
        raise ValueError(f"Expected a fixture URI beginning with {base}")
    prefix = f"JSON-Schema-Test-Suite-{REVISION}/remotes/"
    with pinned_archive(path) as archive:
        member = prefix + document[len(base):]
        if not member.endswith(".json") or member not in archive.namelist():
            raise ValueError(f"No pinned remote document for {document}. Inspect the --case schema for an embedded $id.")
        schema = json.loads(archive.read(member))
    return dict(revision=REVISION, documentUri=document, fragment=fragment, schema=schema)


def replay(path):
    from jsonschema import Draft7Validator, Draft202012Validator
    from referencing import Registry
    if version("jsonschema") != "4.25.1":
        raise ValueError("Expected jsonschema 4.25.1")
    with pinned_archive(path) as archive:
        for dialect, validator in (("draft7", Draft7Validator), ("draft2020-12", Draft202012Validator)):
            total = matched = 0
            for name in FILES:
                filename = f"JSON-Schema-Test-Suite-{REVISION}/tests/{dialect}/{name}.json"
                for group in json.loads(archive.read(filename)):
                    check = validator(group["schema"], registry=Registry())
                    for case in group["tests"]:
                        total += 1
                        if check.is_valid(case["data"]) == case["valid"]:
                            matched += 1
                        else:
                            print(name, group["description"], case["description"])
            print(dialect, matched, "/", total)
    schema = {"definitions": {"amount": {"type": "integer"}},
              "$ref": "#/definitions/amount", "minimum": 10}
    for validator in (Draft7Validator, Draft202012Validator):
        print(validator.__name__, [(v, validator(schema, registry=Registry()).is_valid(v)) for v in (5, 10, "5")])


def check_repairs():
    from jsonschema import Draft7Validator, Draft202012Validator
    from referencing import Registry
    definition = {"amount": {"type": "integer"}}
    worker = {"$defs": definition, "definitions": definition,
              "$ref": "#/$defs/amount", "minimum": 10}
    portable = {"definitions": definition,
                "allOf": [{"$ref": "#/definitions/amount"}, {"minimum": 10}]}
    cases = [(5, False), (9, False), (10, True), (11, True), (10.0, True),
             (10.5, False), ("10", False), (True, False), (None, False),
             ([], False), ({}, False)]
    for name, candidate in (("worker", worker), ("portable", portable)):
        for dialect in (Draft7Validator, Draft202012Validator):
            dialect.check_schema(candidate)
            check = dialect(candidate, registry=Registry())
            misses = [value for value, expected in cases if check.is_valid(value) != expected]
            print(name, dialect.__name__, "mismatches", misses, "of", len(cases))
            if name == "portable" and misses:
                raise AssertionError("portable repair failed its contract")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--remote", metavar="URI", help="read the full pinned remote document for a suite fixture URI")
    mode.add_argument("--case", nargs=4, metavar=("DIALECT", "FILE", "GROUP", "TEST"),
                        help="export one top-level suite fixture by zero-based indices")
    parser.add_argument("--show-expected", action="store_true", help="include the suite verdict in --case output")
    args = parser.parse_args()
    if args.show_expected and not args.case:
        parser.error("--show-expected requires --case")
    if args.case or args.remote is not None:
        try:
            result = (lookup_case(args.archive, *args.case, args.show_expected) if args.case
                      else lookup_remote(args.archive, args.remote))
            print(json.dumps(result))
        except (ValueError, OSError) as error:
            parser.error(str(error))
    else:
        replay(args.archive)
        check_repairs()
