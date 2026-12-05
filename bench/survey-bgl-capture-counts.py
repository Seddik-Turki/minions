"""Compare saved-stream FATAL counts with the severity field in the pinned BGL archive."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile


def check_capture(data, stream, cli):
    stream.write_bytes(data)
    rows = data.splitlines()
    matches = [i for i, row in enumerate(rows, 1) if b"FATAL" in row]
    expected = {
        "scannedLines": len(rows), "matchingLines": len(matches), "occurrences": data.count(b"FATAL"),
        "firstMatchingLine": matches[0] if matches else None, "lastMatchingLine": matches[-1] if matches else None,
    }
    output = subprocess.check_output(["node", str(cli), "captures", "count", stream.stem, "stdout",
                                      "--text=FATAL", "--locations", "--workspace", str(stream.parent.parent)])
    if json.loads(output) != expected:
        raise ValueError("Capture counts or locations differ from independent scan")
    return expected


def replay(archive):
    with archive.open("rb") as source:
        if hashlib.file_digest(source, "md5").hexdigest() != "4452953c470f2d95fcb32d5f6e733f7a":
            raise ValueError("Unexpected BGL archive digest")
    cli = Path(__file__).resolve().parents[1] / "bin" / "free-sidekick.mjs"
    captures = lines = literal = occurrences = severity = 0
    first_extra = None
    with TemporaryDirectory() as folder, ZipFile(archive) as zipped, zipped.open("BGL.log") as source:
        stream = Path(folder) / "minions-captures" / "2026-01-02T03-04-05-000Z-0123456789ab.stdout"
        stream.parent.mkdir()
        data = bytearray()
        def finish():
            nonlocal captures, literal, occurrences
            counts = check_capture(data, stream, cli)
            captures += 1
            literal += counts["matchingLines"]
            occurrences += counts["occurrences"]
            data.clear()
        for row in source:
            if len(data) + len(row) > 16 << 20:
                finish()
            data.extend(row)
            lines += 1
            fields = row.split(None, 9)
            level = fields[7 if fields[5:7] == [b"RAS", b"KERNEL"] else 8]
            if level == b"FATAL":
                severity += 1
            elif first_extra is None and b"FATAL" in row:
                first_extra = {"line": lines, "level": level.decode()}
        if data:
            finish()
    print(json.dumps(dict(captures=captures, lines=lines, literal=literal, occurrences=occurrences,
                          severity=severity, firstExtra=first_extra)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    replay(parser.parse_args().archive)
