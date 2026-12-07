"""Compare two classification runs against the same labeled example manifest."""
import argparse
import csv
import json
from pathlib import Path


def records(path, fields):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        header = next(reader, [])
        for field in fields:
            if header.count(field) != 1:
                raise ValueError(f"{path}: expected one column named {field!r}")
        indices = [header.index(field) for field in fields]
        result = {}
        for row in reader:
            if not row:
                continue
            if len(row) != len(header):
                raise ValueError(f"{path}:{reader.line_num}: wrong number of columns")
            values = [row[i] for i in indices]
            for field, value in zip(fields, values):
                if not value.strip():
                    raise ValueError(f"{path}:{reader.line_num}: empty {field}")
            identifier, *payload = values
            if identifier in result:
                raise ValueError(f"{path}:{reader.line_num}: duplicate ID {identifier!r}")
            result[identifier] = payload
        return result


def compare(manifest, first, second, *, changed_ids_for=None, label_changes_for=None):
    expected = records(manifest, ("id", "group", "truth"))
    runs = []
    for path in (first, second):
        predictions = records(path, ("id", "prediction"))
        for description, ids in (("missing", expected.keys() - predictions.keys()),
                                 ("unexpected", predictions.keys() - expected.keys())):
            if ids:
                raise ValueError(f"{path}: {len(ids)} {description} IDs, including {min(ids)!r}")
        runs.append(predictions)
    if label_changes_for is not None:
        if changed_ids_for is not None:
            raise ValueError("select only one group report")
        group_rows = [(identifier, truth) for identifier, (group, truth) in expected.items()
                      if group == label_changes_for]
        if not group_rows:
            raise ValueError(f"unknown group {label_changes_for!r}")
        changes = []
        for identifier, truth in group_rows:
            left, right = (run[identifier][0] for run in runs)
            if left != right:
                changes.append({"id": identifier, "truth": truth, "first": left, "second": right})
        return {"group": label_changes_for, "examples": len(group_rows), "labelChanges": changes}
    groups = {}
    changed = {"firstOnly": [], "secondOnly": []}
    cells = ("neither", "secondOnly", "firstOnly", "both")
    for identifier, (group, truth) in expected.items():
        if group not in groups:
            groups[group] = dict.fromkeys(cells, 0)
        first_correct = runs[0][identifier][0] == truth
        second_correct = runs[1][identifier][0] == truth
        if first_correct:
            outcome = "both" if second_correct else "firstOnly"
        else:
            outcome = "secondOnly" if second_correct else "neither"
        groups[group][outcome] += 1
        if group == changed_ids_for and outcome in changed:
            changed[outcome].append(identifier)
    if changed_ids_for is not None:
        if changed_ids_for not in groups:
            raise ValueError(f"unknown group {changed_ids_for!r}")
        return {"group": changed_ids_for, "counts": groups[changed_ids_for], "changedIds": changed}
    return {"examples": len(expected), "groups": groups}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, help="CSV with id, group and truth columns")
    parser.add_argument("first", type=Path, help="first run CSV with id and prediction columns")
    parser.add_argument("second", type=Path, help="second run with the same schema")
    reports = parser.add_mutually_exclusive_group()
    reports.add_argument("--changed-ids-for", metavar="GROUP",
                        help="return this group's counts and IDs correct under exactly one run, in manifest order")
    reports.add_argument("--label-changes-for", metavar="GROUP",
                         help="return ID, truth and both predictions for every changed label in manifest order")
    args = parser.parse_args()
    try:
        report = compare(args.manifest, args.first, args.second, changed_ids_for=args.changed_ids_for,
                         label_changes_for=args.label_changes_for)
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"Could not compare predictions: {error}\n")
    print(json.dumps(report, ensure_ascii=True, sort_keys=True))
