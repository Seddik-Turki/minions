"""Audit top-level attachment filename coverage in the pinned CPython MIME fixtures."""
import argparse
from collections import Counter
from email import policy
from email.parser import BytesParser
import hashlib
import json
from pathlib import Path
import re
import tarfile


def audit(archive):
    expected = "795c34f44df45a0e9b9710c8c71c15c671871524cd412ca14def212e8ccb155d"
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError("Expected the Python-3.12.0.tar.xz release archive")
    totals = Counter()
    examples = {}
    parser = BytesParser(policy=policy.default)
    with tarfile.open(archive, "r:xz") as source:
        for member in source:
            if not member.isfile() or not re.fullmatch(r"Python-3\.12\.0/Lib/test/test_email/data/msg_[^/]+\.txt", member.name):
                continue
            with source.extractfile(member) as fixture:
                mail = parser.parsebytes(fixture.read())
            attachments = list(mail.iter_attachments())
            top = {id(part) for part in attachments}
            nested_names = [p.get_filename() for p in mail.walk()
                            if p is not mail and id(p) not in top and p.get_filename()]
            flags = {
                "messages": True,
                "with_top_level_candidates": bool(attachments),
                "with_unnamed_top_level_candidates": any(not p.get_filename() for p in attachments),
                "with_named_parts_outside_top_level_candidates": bool(nested_names),
                "with_parser_defects": any(p.defects for p in mail.walk()),
            }
            for key, present in flags.items():
                if present:
                    totals[key] += 1
                    if key != "messages":
                        examples.setdefault(key, []).append(Path(member.name).name)
    return {"counts": dict(totals), "fixtureIds": {k: sorted(v) for k, v in examples.items()}}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archive", type=Path)
    print(json.dumps(audit(cli.parse_args().archive), indent=2))
