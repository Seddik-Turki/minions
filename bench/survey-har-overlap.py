"""Count same-participant, exact half-window matches across UCI HAR splits."""
import argparse
import hashlib
import io
import json
import random
import re
from array import array
from collections import Counter, defaultdict
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from itertools import zip_longest
from math import dist
from contextlib import ExitStack
from zipfile import BadZipFile, ZipFile


def split_manifest(data):
    report = {}
    participants = {}
    for split in ("train", "test"):
        base = f"UCI HAR Dataset/{split}"
        subjects = list(map(int, data.read(f"{base}/subject_{split}.txt").split()))
        labels = list(map(int, data.read(f"{base}/y_{split}.txt").split()))
        if len(subjects) != len(labels):
            raise ValueError(f"{split} manifest length mismatch: {len(subjects)} subjects, {len(labels)} labels")
        digest = hashlib.sha256()
        for subject, label in zip(subjects, labels):
            digest.update(f"{subject},{label}\n".encode("ascii"))
        participants[split] = Counter(subjects)
        report[split] = {"windows": len(subjects), "participantIds": sorted(participants[split]),
                         "activityCounts": dict(sorted(Counter(labels).items())),
                         "orderedSubjectActivitySha256": digest.hexdigest()}
    shared = sorted(participants["train"].keys() & participants["test"].keys())
    report["sharedParticipantIds"] = shared
    report["testWindowsFromTrainingParticipants"] = sum(participants["test"][p] for p in shared)
    return report


def windows(archive, split):
    base = f"UCI HAR Dataset/{split}"
    with ExitStack() as stack:
        subjects = stack.enter_context(archive.open(f"{base}/subject_{split}.txt"))
        axes = [stack.enter_context(archive.open(
            f"{base}/Inertial Signals/total_acc_{axis}_{split}.txt"
        )) for axis in "xyz"]
        for subject, *channels in zip(subjects, *axes, strict=True):
            values = [line.split() for line in channels]
            if any(len(axis) != 128 for axis in values):
                raise ValueError("Expected 128 readings per acceleration channel")
            halves = [tuple(b" ".join(axis[start:start + 64]) for axis in values)
                      for start in (0, 64)]
            yield int(subject), halves[0], halves[1]


def compare(rows, test_indices):
    starts, ends = set(), set()
    for i, (subject, first, last) in enumerate(rows):
        if i not in test_indices:
            starts.add((subject, first))
            ends.add((subject, last))
    prior = following = either = both = 0
    for i in test_indices:
        subject, first, last = rows[i]
        left = (subject, first) in ends
        right = (subject, last) in starts
        prior += left
        following += right
        either += left or right
        both += left and right
    return dict(test=len(test_indices), firstMatchesTrainingEnd=prior,
                lastMatchesTrainingStart=following, either=either, both=both)


def score_lookup(rows, labels, test_indices):
    starts, ends = {}, {}
    for i, ((subject, first, last), label) in enumerate(zip(rows, labels, strict=True)):
        if i not in test_indices:
            starts.setdefault((subject, first), set()).add(label)
            ends.setdefault((subject, last), set()).add(label)

    correct = wrong = conflicting = missing = 0
    for i in test_indices:
        subject, first, last = rows[i]
        matches = ends.get((subject, first), set()) | starts.get((subject, last), set())
        if not matches:
            missing += 1
        elif len(matches) > 1:
            conflicting += 1
        elif labels[i] in matches:
            correct += 1
        else:
            wrong += 1
    return dict(test=len(test_indices), correct=correct, wrong=wrong,
                conflicting=conflicting, noMatch=missing)


def centroid_predictions(features, labels, test_indices):
    sums = {}
    counts = Counter()
    for i, (row, label) in enumerate(zip(features, labels, strict=True)):
        if i in test_indices:
            continue
        if label not in sums:
            sums[label] = [0.0] * len(row)
        for j, value in enumerate(row):
            sums[label][j] += value
        counts[label] += 1
    centers = {label: [v / counts[label] for v in sums[label]] for label in sorted(sums)}
    return {i: min(centers, key=lambda label: dist(features[i], centers[label]))
            for i in test_indices}


def balanced_review(rows, labels, cell=None):
    selected_rows = []
    first_owner = {}
    capacity = Counter()
    participants = set()
    previous_selected = False
    conflicts = 0
    for i, ((person, first, last), label) in enumerate(zip(rows, labels, strict=True)):
        participants.add(person)
        overlaps_previous = False
        for half in {first, last}:
            owner = first_owner.setdefault((person, half), i)
            if owner == i:
                continue
            if owner != i - 1 or labels[owner] != label:
                raise ValueError("Shared halves must form consecutive runs within one activity")
            overlaps_previous = True
        conflicts += overlaps_previous
        selected = not (overlaps_previous and previous_selected)
        if selected:
            capacity[person, label] += 1
            if cell == (person, label):
                selected_rows.append(i + 1)
        previous_selected = selected
    quota = min((capacity[p, a] for p in participants for a in range(1, 7)), default=0)
    if cell is not None:
        if cell[0] not in participants or cell[1] not in range(1, 7):
            raise ValueError("Unknown participant or activity for this split")
        return dict(participant=cell[0], activity=cell[1], perPersonActivity=quota,
                    rows=selected_rows[:quota])
    return dict(conflictingPairs=conflicts, selectableWindows=sum(capacity.values()),
                perPersonActivity=quota, balancedWindows=6 * len(participants) * quota)


def confusion_report(predictions, labels, subjects, offset):
    errors = defaultdict(list)
    actual_counts = defaultdict(Counter)
    for i in sorted(predictions):
        actual, predicted = labels[i], predictions[i]
        actual_counts[actual][subjects[i - offset]] += 1
        if actual != predicted:
            errors[actual, predicted].append(i - offset + 1)
    pairs = []
    for (actual, predicted), ids in sorted(errors.items(), key=lambda item: (-len(item[1]), item[0])):
        people = Counter(subjects[row - 1] for row in ids)
        pairs.append(dict(actual=actual, predicted=predicted, windows=len(ids),
                          participantCounts=dict(sorted(people.items())), firstTestRow=ids[0]))
    return dict(testWindows=len(predictions), errors=sum(len(ids) for ids in errors.values()),
                actualParticipantWindows=dict(sorted(actual_counts.items())), pairs=pairs)


def individual_review_queue(predictions, labels, subjects, offset, budget):
    windows = Counter(subjects)
    errors = defaultdict(list)
    for i in sorted(predictions):
        if predictions[i] != labels[i]:
            errors[subjects[i - offset]].append(i - offset + 1)

    rates = sorted({Fraction(left, count) for person, count in windows.items()
                    for left in range(len(errors[person]) + 1)})
    for rate in rates:
        needed = {person: max(0, len(errors[person]) - int(rate * count))
                  for person, count in windows.items()}
        if sum(needed.values()) <= budget:
            rows = sorted(row for person, count in needed.items() for row in errors[person][:count])
            return dict(split="test", budget=budget, selected=len(rows), rows=rows,
                        worstRemainingRate=[rate.numerator, rate.denominator])
    raise ValueError("Expected at least one labeled test window")


def feature_names(data):
    names = []
    with data.open("UCI HAR Dataset/features.txt") as source:
        for width, line in enumerate(source, 1):
            position, feature = line.decode("utf-8").split()
            if int(position) != width:
                raise ValueError(f"Unexpected feature position on dictionary line {width}")
            names.append(feature)
    return names


def feature_row(data, split, row_number):
    if split not in ("train", "test") or row_number < 1:
        raise ValueError("Expected train or test and a positive one-based row")
    names = feature_names(data)
    with data.open(f"UCI HAR Dataset/{split}/X_{split}.txt") as source:
        for index, line in enumerate(source, 1):
            if index == row_number:
                values = line.decode("ascii").split()
                if len(values) != len(names):
                    raise ValueError(f"Feature count differs from dictionary at {split} row {index}")
                return names, values
    raise ValueError(f"Row {row_number} is outside the {split} matrix")


def feature_values(data, split, row_number, name):
    names, values = feature_row(data, split, row_number)
    matches = [dict(column=i, value=value) for i, (feature, value)
               in enumerate(zip(names, values), 1) if feature == name]
    return dict(split=split, row=row_number, feature=name, matches=matches)


def feature_cell(data, split, row_number, column):
    names, values = feature_row(data, split, row_number)
    if not 1 <= column <= len(names):
        raise ValueError(f"Expected a one-based feature column between 1 and {len(names)}")
    return dict(split=split, row=row_number, column=column, feature=names[column - 1], value=values[column - 1])


def matching_feature_rows(data, split, column, printed_value, also_values=(), also_rounded=()):
    if split not in ("train", "test"):
        raise ValueError("Expected train or test for feature row lookup")
    names = feature_names(data)
    if not 1 <= column <= len(names):
        raise ValueError(f"Expected a one-based feature column between 1 and {len(names)}")
    evidence = {column: printed_value}
    for field in also_values:
        number, separator, value = field.partition("=")
        if not separator or not number.isascii() or not number.isdecimal():
            raise ValueError("Expected --also-value COLUMN=TEXT")
        other = int(number)
        if not 1 <= other <= len(names):
            raise ValueError(f"Expected a one-based feature column between 1 and {len(names)}")
        if other in evidence and evidence[other] != value:
            raise ValueError(f"Conflicting printed values for column {other}")
        evidence[other] = value
    rounded = []
    for field in also_rounded:
        match = re.fullmatch(r"([0-9]+)=([+-]?[0-9]+(?:[.][0-9]+)?)", field)
        if not match:
            raise ValueError("Expected --also-rounded COLUMN=FIXED_DECIMAL")
        other = int(match[1])
        if not 1 <= other <= len(names):
            raise ValueError(f"Expected a one-based feature column between 1 and {len(names)}")
        value = Decimal(match[2])
        places = -value.as_tuple().exponent
        rounded.append((other, match[2], places, Fraction(value)))
    tokens = [(col - 1, value.encode("ascii")) for col, value in evidence.items()]
    rows = []
    with data.open(f"UCI HAR Dataset/{split}/X_{split}.txt") as source:
        for index, line in enumerate(source, 1):
            cells = line.split()
            if len(cells) != len(names):
                raise ValueError(f"Feature count differs from dictionary at {split} row {index}")
            if all(cells[pos] == token for pos, token in tokens):
                if all(round(Fraction(finite_decimal(cells[col - 1].decode("ascii"))), places) == target
                       for col, _, places, target in rounded):
                    rows.append(index)
    result = dict(split=split, column=column, feature=names[column - 1], value=printed_value, rows=rows)
    if rounded:
        result["alsoRounded"] = [{"column": col, "value": text} for col, text, _, _ in rounded]
    if also_values:
        result["alsoValues"] = [{"column": col, "value": evidence[col]} for col in sorted(evidence) if col != column]
    return result


def finite_decimal(token):
    try:
        value = Decimal(token)
    except InvalidOperation:
        raise ValueError(f"Expected a finite decimal, got {token!r}") from None
    if not value.is_finite():
        raise ValueError(f"Expected a finite decimal, got {token!r}")
    return value


def feature_maximum(data, split, row_number):
    names, values = feature_row(data, split, row_number)
    if not values:
        raise ValueError(f"No feature readings at {split} row {row_number}")
    magnitudes = [finite_decimal(value).copy_abs() for value in values]
    largest = max(magnitudes)
    ties = [dict(column=i, feature=names[i-1], value=values[i-1])
            for i, magnitude in enumerate(magnitudes, 1) if magnitude == largest]
    return dict(split=split, row=row_number, selectedColumn=ties[0]["column"], ties=ties)


def gravity_sign_changes(data, split):
    names = feature_names(data)
    columns = []
    for axis in "XYZ":
        name = f"tGravityAcc-mean()-{axis}"
        if names.count(name) != 1:
            raise ValueError(f"Expected exactly one feature named {name}")
        columns.append(names.index(name))
    # Count, axis sums (X, Y, Z), and paired products (XY, XZ, YZ).
    people = defaultdict(lambda: defaultdict(lambda: (0,)*7))
    base = f"UCI HAR Dataset/{split}"
    with ExitStack() as stack:
        filenames = [f"{stem}_{split}.txt" for stem in ("subject", "y", "X")]
        streams = [stack.enter_context(data.open(f"{base}/{name}")) for name in filenames]
        for number, rows in enumerate(zip_longest(*streams), 1):
            if None in rows:
                missing = ", ".join(name for name, row in zip(filenames, rows) if row is None)
                raise ValueError(f"{split} row {number} missing from {missing}")
            person, activity, line = rows
            fields = line.split()
            if len(fields) != len(names):
                raise ValueError(f"Feature count differs from dictionary at {split} row {number}")
            x, y, z = (Fraction(finite_decimal(fields[i].decode("ascii"))) for i in columns)
            activities = people[int(person)]
            key = int(activity)
            update = (1, x, y, z, x*y, x*z, y*z)
            activities[key] = tuple(old + new for old, new in zip(activities[key], update))

    def cross(totals, i, j, product):
        return totals[product] - totals[i] * totals[j] / totals[0]

    pairs = {}
    for pair, i, j, product in (("XY", 1, 2, 4), ("XZ", 1, 3, 5), ("YZ", 2, 3, 6)):
        before, after, excluded = set(), set(), []
        for person, activities in sorted(people.items()):
            pooled = cross(tuple(map(sum, zip(*activities.values()))), i, j, product)
            adjusted = sum(cross(group, i, j, product) for group in activities.values())
            if not pooled or not adjusted:
                excluded.append(person)
                continue
            if pooled > 0:
                before.add(person)
            if adjusted > 0:
                after.add(person)
        n = len(people) - len(excluded)
        a, b = len(before), len(after)
        pairs[pair] = dict(eligible=n, positiveBefore=a, positiveAfter=b,
                           minimumChanged=abs(a-b), maximumChanged=min(a+b, 2*n-a-b),
                           changedParticipantIds=sorted(before ^ after),
                           zeroCrossProductParticipantIds=excluded)
    return dict(split=split, participants=len(people), pairs=pairs)


def gravity_review_queue(report, minimum):
    changed = defaultdict(list)
    unknown = defaultdict(list)
    for pair, result in report["pairs"].items():
        for person in result["changedParticipantIds"]:
            changed[person].append(pair)
        for person in result["zeroCrossProductParticipantIds"]:
            unknown[person].append(pair)
    tickets, unresolved = [], []
    for person in sorted(changed.keys() | unknown.keys()):
        flips = changed[person]
        if len(flips) >= minimum:
            tickets.append(dict(participantId=person, changedPairs=flips))
        elif len(flips) + len(unknown[person]) >= minimum:
            unresolved.append(dict(participantId=person, changedPairs=flips,
                                   excludedPairs=unknown[person]))
    return dict(split=report["split"], participants=report["participants"],
                minChangedPairs=minimum, tickets=tickets, unresolved=unresolved)


def training_range_exceptions(data, row_number, *more_rows):
    requested = (row_number, *more_rows)
    pending = set(requested)
    if min(pending) < 1:
        raise ValueError("Expected a positive one-based test row")
    names = feature_names(data)
    lows, highs = [], []
    with data.open("UCI HAR Dataset/train/X_train.txt") as source:
        for index, line in enumerate(source, 1):
            fields = line.decode("ascii").split()
            if len(fields) != len(names):
                raise ValueError(f"Feature count differs from dictionary at train row {index}")
            for j, token in enumerate(fields):
                value = finite_decimal(token)
                if index == 1:
                    lows.append((value, token, index))
                    highs.append((value, token, index))
                    continue
                if value < lows[j][0]:
                    lows[j] = value, token, index
                if value > highs[j][0]:
                    highs[j] = value, token, index
    if not lows:
        raise ValueError("Training matrix has no measurements")
    results = {}
    with data.open("UCI HAR Dataset/test/X_test.txt") as source:
        for index, line in enumerate(source, 1):
            if index not in pending:
                continue
            tokens = line.decode("ascii").split()
            if len(tokens) != len(names):
                raise ValueError(f"Feature count differs from dictionary at test row {index}")
            exceptions = []
            for j, token in enumerate(tokens):
                value = finite_decimal(token)
                if value < lows[j][0]:
                    direction, bound = "below", lows[j]
                elif value > highs[j][0]:
                    direction, bound = "above", highs[j]
                else:
                    continue
                exceptions.append(dict(column=j+1, feature=names[j], value=token, direction=direction,
                                       trainingLimit=bound[1], trainingRow=bound[2]))
            results[index] = dict(split="test", row=index, exceptions=exceptions)
            pending.remove(index)
            if not pending:
                break
    if pending:
        raise ValueError(f"Row {min(pending)} is outside the test matrix")
    if not more_rows:
        return results[row_number]
    return [results[index] for index in requested]


def feature_changes(data, split, column, threshold):
    if split not in ("train", "test"):
        raise ValueError("SPLIT must be train or test")
    column = int(column)
    names = feature_names(data)
    if not 1 <= column <= len(names):
        raise ValueError(f"Expected a feature column between 1 and {len(names)}")
    limit = Fraction(finite_decimal(threshold))
    if limit < 0:
        raise ValueError("Change threshold must be nonnegative")
    hits = []
    eligible = 0
    previous_group = previous_value = None
    with ExitStack() as stack:
        streams = [stack.enter_context(data.open(f"UCI HAR Dataset/{split}/{field}_{split}.txt"))
                   for field in ("subject", "y", "X")]
        for index, (subject, activity, vector) in enumerate(zip(*streams, strict=True), 1):
            values = vector.split()
            if len(values) != len(names):
                raise ValueError(f"Feature count differs from dictionary at {split} row {index}")
            group = (int(subject), int(activity))
            value = Fraction(finite_decimal(values[column - 1].decode("ascii")))
            if group == previous_group:
                eligible += 1
                if abs(value - previous_value) > limit:
                    hits.append(index)
            previous_group, previous_value = group, value
    return dict(split=split, column=column, feature=names[column-1], thresholdExclusive=threshold,
                eligiblePairs=eligible, rows=hits)


def feature_interval(data, split, row_number, lower, upper, requested=None):
    lo, hi = finite_decimal(lower), finite_decimal(upper)
    if lo >= hi:
        raise ValueError("Lower bound must be less than upper bound")
    _, values = feature_row(data, split, row_number)
    candidates = range(1, len(values) + 1)
    result = dict(split=split, row=row_number, lowerInclusive=lower, upperExclusive=upper)
    if requested is not None:
        if any(i not in candidates for i in requested):
            raise ValueError(f"Expected feature column IDs between 1 and {len(values)}")
        candidates = sorted(set(requested))
        result["requestedColumns"] = candidates
    result["columns"] = [i for i in candidates if lo <= finite_decimal(values[i - 1]) < hi]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("uci_download", help="UCI dataset 240 outer ZIP")
    parser.add_argument("--label-lookup", action="store_true", help="score unanimous matching training labels")
    parser.add_argument("--centroid", action="store_true", help="fit one nearest-centroid classifier per split")
    parser.add_argument("--balanced-review", action="store_true", help="size balanced samples without reused exact half-windows")
    parser.add_argument("--review-rows", nargs=3, metavar=("SPLIT", "PERSON", "ACTIVITY"),
                        help="export one balanced review cell as one-based archive row numbers")
    parser.add_argument("--centroid-errors", action="store_true",
                        help="export published-split error counts by actual and predicted activity")
    parser.add_argument("--individual-review-budget", type=int, metavar="WINDOWS",
                        help="with --centroid-errors, return the shortest test-row queue attaining the best worst participant rate")
    lookups = parser.add_mutually_exclusive_group()
    lookups.add_argument("--gravity-sign-changes", choices=("train", "test"),
                         help="compare participant gravity-axis signs before and after centering within activity")
    lookups.add_argument("--split-manifest", action="store_true",
                         help="report participant IDs, activity counts and cross-split participant overlap")
    lookups.add_argument("--feature-changes", nargs=3, metavar=("SPLIT", "COLUMN", "THRESHOLD"),
                         help="list later row IDs where a same-person, same-activity adjacent change exceeds THRESHOLD")
    lookups.add_argument("--feature-interval", nargs=4, metavar=("SPLIT", "ROW", "LOWER", "UPPER"),
                         help="list one-based columns with LOWER <= recorded decimal < UPPER")
    lookups.add_argument("--training-range-exceptions", nargs="+", type=int, metavar="TEST_ROW",
                         help="show test values outside training ranges and their first training witnesses")
    lookups.add_argument("--feature-maximum", nargs=2, metavar=("SPLIT", "ROW"),
                         help="return every maximum-magnitude feature and the lowest tied column")
    lookups.add_argument("--find-feature-rows", nargs=2, metavar=("SPLIT", "COLUMN"),
                         help="find one-based rows containing the exact printed value in a numbered column")
    parser.add_argument("--also-rounded", action="append", default=[], metavar="COLUMN=FIXED_DECIMAL",
                        help="match a rounded value at its displayed decimal places, ties to even (repeatable)")
    parser.add_argument("--also-value", action="append", default=[], metavar="COLUMN=TEXT",
                        help="with --find-feature-rows, require another exact cell on the same row (repeatable)")
    parser.add_argument("--printed-value", metavar="TEXT",
                        help="with --find-feature-rows, match this exact ASCII token (use = for negative exponents)")
    lookups.add_argument("--feature-cell", nargs=3, metavar=("SPLIT", "ROW", "COLUMN"),
                         help="reopen a one-based matrix cell with its feature label and original value text")
    lookups.add_argument("--feature-values", nargs=3, metavar=("SPLIT", "ROW", "NAME"),
                        help="show all exact-name columns and their recorded values at one matrix row")
    parser.add_argument("--columns", type=int, nargs="+", metavar="ID",
                        help="restrict --feature-interval to these one-based feature IDs")
    parser.add_argument("--min-changed-pairs", choices=(1, 2, 3), type=int,
                        help="with --gravity-sign-changes, list participants meeting this threshold and unresolved cases")
    args = parser.parse_args()
    if args.min_changed_pairs is not None and not args.gravity_sign_changes:
        parser.error("--min-changed-pairs requires --gravity-sign-changes")
    if args.individual_review_budget is not None and (not args.centroid_errors or args.individual_review_budget < 0):
        parser.error("--individual-review-budget requires --centroid-errors and a nonnegative budget")
    if args.columns and not args.feature_interval:
        parser.error("--columns requires --feature-interval")
    if args.also_rounded and not args.find_feature_rows:
        parser.error("--also-rounded requires --find-feature-rows")
    if args.also_value and not args.find_feature_rows:
        parser.error("--also-value requires --find-feature-rows")
    if (args.printed_value is not None) != bool(args.find_feature_rows):
        parser.error("--find-feature-rows and --printed-value must be used together")
    lookup = args.feature_cell or args.feature_values or args.feature_interval or args.feature_maximum
    if (lookup or args.find_feature_rows or args.gravity_sign_changes or args.split_manifest or args.feature_changes or args.training_range_exceptions is not None) and any((args.centroid_errors, args.review_rows, args.centroid,
                                    args.label_lookup, args.balanced_review)):
        parser.error("Feature lookups must run standalone" if not args.split_manifest else "--split-manifest must run standalone")
    if args.centroid_errors and (args.review_rows or args.centroid or args.label_lookup or args.balanced_review):
        parser.error("--centroid-errors is a standalone export")
    if args.review_rows and (args.centroid or args.label_lookup or args.balanced_review):
        parser.error("--review-rows is a standalone export")
    with ExitStack() as archives:
        try:
            outer = archives.enter_context(ZipFile(args.uci_download))
        except (OSError, BadZipFile) as error:
            parser.error(f"Could not open {args.uci_download}: {error}")
        member = "UCI HAR Dataset.zip"
        try:
            data = archives.enter_context(ZipFile(io.BytesIO(outer.read(member))))
        except (KeyError, OSError, BadZipFile) as error:
            parser.error(f"Could not open {member} inside {args.uci_download}: {error}")
        if args.split_manifest or args.gravity_sign_changes:
            try:
                result = gravity_sign_changes(data, args.gravity_sign_changes) if args.gravity_sign_changes else split_manifest(data)
                if args.min_changed_pairs is not None:
                    result = gravity_review_queue(result, args.min_changed_pairs)
            except (ValueError, KeyError) as error:
                parser.error(str(error))
            print(json.dumps(result))
            return
        if args.training_range_exceptions is not None:
            try:
                result = training_range_exceptions(data, *args.training_range_exceptions)
            except (ValueError, KeyError) as error:
                parser.error(str(error))
            print(json.dumps(result))
            return
        if args.find_feature_rows:
            split, column = args.find_feature_rows
            try:
                result = matching_feature_rows(data, split, int(column), args.printed_value, args.also_value, args.also_rounded)
            except (ValueError, KeyError) as error:
                parser.error(str(error))
            print(json.dumps(result))
            return
        if args.feature_changes:
            try:
                result = feature_changes(data, *args.feature_changes)
            except (ValueError, KeyError) as error:
                parser.error(str(error))
            print(json.dumps(result))
            return
        if lookup:
            split, row, *criteria = lookup
            try:
                row_number = int(row)
            except ValueError:
                parser.error("Feature lookup expects a positive one-based row number")
            try:
                if args.feature_cell:
                    result = feature_cell(data, split, row_number, int(criteria[0]))
                elif args.feature_values:
                    result = feature_values(data, split, row_number, *criteria)
                elif args.feature_maximum:
                    result = feature_maximum(data, split, row_number)
                else:
                    result = feature_interval(data, split, row_number, *criteria, requested=args.columns)
            except (ValueError, KeyError) as error:
                parser.error(str(error))
            print(json.dumps(result))
            return
        if args.review_rows:
            split, person, activity = args.review_rows
            if split not in ("train", "test"):
                parser.error("SPLIT must be train or test")
            try:
                cell = int(person), int(activity)
                raw = data.read(f"UCI HAR Dataset/{split}/y_{split}.txt")
                result = balanced_review(windows(data, split), list(map(int, raw.split())), cell)
            except ValueError as error:
                parser.error(str(error))
            print(json.dumps({"split": split, **result}))
            return
        if args.centroid_errors:
            subjects = list(map(int, data.read("UCI HAR Dataset/test/subject_test.txt").split()))
            split_sizes = {}
        else:
            train = list(windows(data, "train"))
            test = list(windows(data, "test"))
            split_sizes = {"train": len(train), "test": len(test)}
        if args.label_lookup or args.centroid or args.balanced_review or args.centroid_errors:
            labels = []
            for split in ("train", "test"):
                raw = data.read(f"UCI HAR Dataset/{split}/y_{split}.txt")
                values = list(map(int, raw.split()))
                if split in split_sizes and len(values) != split_sizes[split]:
                    raise ValueError(f"{split} label count differs from its window count")
                split_sizes[split] = len(values)
                labels.extend(values)
        if args.centroid or args.centroid_errors:
            features = []
            for split, size in split_sizes.items():
                with data.open(f"UCI HAR Dataset/{split}/X_{split}.txt") as source:
                    vectors = [array("d", map(float, line.split())) for line in source]
                if len(vectors) != size or any(len(row) != 561 for row in vectors):
                    raise ValueError(f"Unexpected {split} feature dimensions")
                features.extend(vectors)
    if args.centroid_errors:
        if len(subjects) != split_sizes["test"]:
            raise ValueError("Test participant count differs from the test label count")
        offset = split_sizes["train"]
        predictions = centroid_predictions(features, labels, set(range(offset, len(features))))
        if args.individual_review_budget is None:
            result = confusion_report(predictions, labels, subjects, offset)
        else:
            result = individual_review_queue(predictions, labels, subjects, offset, args.individual_review_budget)
        print(json.dumps(result))
        return
    if args.balanced_review:
        print("Training balanced review:", balanced_review(train, labels[:len(train)]))
        print("Test balanced review:", balanced_review(test, labels[len(train):]))
    rows = train + test
    official = set(range(len(train), len(rows)))
    shuffled = set(random.Random(42).sample(range(len(rows)), len(test)))
    print("Published:", compare(rows, official))
    print("Random windows:", compare(rows, shuffled))
    if args.label_lookup:
        print("Published label lookup:", score_lookup(rows, labels, official))
        print("Random windows label lookup:", score_lookup(rows, labels, shuffled))

    if args.centroid:
        shared = official & shuffled
        shared_correct = []
        for name, held_out in (("Published", official), ("Random windows", shuffled)):
            predictions = centroid_predictions(features, labels, held_out)
            shared_correct.append({i for i in shared if predictions[i] == labels[i]})
            for scope, indices in (("all", held_out), ("shared", shared)):
                correct = sum(predictions[i] == labels[i] for i in indices)
                print(f"{name} centroid ({scope}): {correct}/{len(indices)} correct")

        published, random_windows = shared_correct
        print("Shared rows correct only on published fit:", len(published - random_windows))
        print("Shared rows correct only on random-window fit:", len(random_windows - published))
        subject_totals = Counter(rows[i][0] for i in shared)
        published_hits = Counter(rows[i][0] for i in published)
        random_hits = Counter(rows[i][0] for i in random_windows)
        differences = [(published_hits[subject] - random_hits[subject]) / total
                       for subject, total in subject_totals.items()]
        print("Shared participants:", len(differences),
              "published better:", sum(d > 0 for d in differences),
              "random better:", sum(d < 0 for d in differences),
              "tied:", sum(d == 0 for d in differences))
        if differences:
            print("Mean participant accuracy difference (published minus random, percentage points):",
                  round(100 * sum(differences) / len(differences), 4))


if __name__ == "__main__":
    main()
