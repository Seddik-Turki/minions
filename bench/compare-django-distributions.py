"""Compare published Django 5.1.4 package paths and bytes without extracting or importing."""
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys
import tarfile
from zipfile import ZipFile


def verify(path, expected):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError(f"unexpected archive digest for {path}")


def record(index, name, stream):
    if name in index:
        raise ValueError(f"duplicate archive path {name}")
    with stream:
        index[name] = hashlib.file_digest(stream, "sha256").hexdigest()


def compare(source, wheel):
    verify(source, "de450c09e91879fa5a307f696e57c851955c910a438a35e6b4c895e86bedc82a")
    verify(wheel, "236e023f021f5ce7dee5779de7b286565fdea5f4ab86bae5338e3f7b69896cf0")
    source_files, wheel_files = {}, {}
    with tarfile.open(source, "r|gz") as archive:
        for item in archive:
            if item.isfile():
                root, separator, name = item.name.partition("/")
                if root != "Django-5.1.4" or not separator:
                    raise ValueError(f"unexpected source path {item.name}")
                record(source_files, name, archive.extractfile(item))
    with ZipFile(wheel) as archive:
        for item in archive.infolist():
            if not item.is_dir():
                record(wheel_files, item.filename, archive.open(item))
    source_only = sorted(source_files.keys() - wheel_files.keys())
    wheel_only = sorted(wheel_files.keys() - source_files.keys())
    common = source_files.keys() & wheel_files.keys()
    return {
        "source_files": len(source_files), "wheel_files": len(wheel_files),
        "metadata_bytes_match": source_files["PKG-INFO"] == wheel_files["Django-5.1.4.dist-info/METADATA"],
        "common": len(common), "changed": sorted(k for k in common if source_files[k] != wheel_files[k]),
        "source_only_by_root": Counter(k.split("/")[0] for k in source_only),
        "wheel_only_by_root": Counter(k.split("/")[0] for k in wheel_only),
        "source_only_package": [k for k in source_only if k.startswith("django/")],
        "wheel_only_package": [k for k in wheel_only if k.startswith("django/")],
    }


if __name__ == "__main__":
    print(json.dumps(compare(Path(sys.argv[1]), Path(sys.argv[2])), indent=2))
