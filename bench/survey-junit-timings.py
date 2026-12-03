"""Measure how often a slowest-test lookup has incomplete or tied evidence."""
import argparse
from collections import Counter
from decimal import Decimal, InvalidOperation
import hashlib
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


def survey(path, prefix, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"unexpected archive digest for {path}")
    counts = Counter()
    with ZipFile(path) as archive:
        for name in archive.namelist():
            if prefix not in name or not name.endswith(".xml"):
                continue
            try:
                root = ET.fromstring(archive.read(name))
            except ET.ParseError:
                continue
            if root.tag not in {"testsuite", "testsuites"}:
                continue
            cases = root.findall(".//testcase")
            if not cases:
                continue
            counts["reports"] += 1
            times = []
            for case in cases:
                value = case.get("time")
                if value is None:
                    counts["missing"] += 1
                    continue
                try:
                    duration = Decimal(value)
                except InvalidOperation:
                    duration = None
                if duration is None or not duration.is_finite() or duration < 0:
                    counts["invalid"] += 1
                    continue
                times.append(duration)
            counts["timed"] += len(times)
            if not times:
                counts["no_times"] += 1
            elif len(times) < len(cases):
                counts["partial"] += 1
            if times and times.count(max(times)) > 1:
                counts["tied_maximum"] += 1
    return dict(sorted(counts.items()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("junitparser_zip", type=Path)
    parser.add_argument("xunit_plugin_zip", type=Path)
    args = parser.parse_args()
    print("junitparser", survey(args.junitparser_zip, "/tests/data/",
          "c31e7c9e3f3bc185cb4f90edd0fa110068bcf65c786f1f623865982776422205"))
    print("xunit-plugin", survey(args.xunit_plugin_zip, "/src/test/resources/",
          "d346082a58cde5561c06ad23011661b59cf2cc4857e9ed14bf63f72b50f0d8f3"))
