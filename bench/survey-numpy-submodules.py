"""Replay the NumPy 2.1.3 submodule inventory from two pinned release tarballs."""
import argparse
import configparser
import hashlib
import json
from pathlib import Path
import tarfile


REPOSITORY_SHA256 = "9e7d5911ea6b4979376f2c45fb619bbd1d23514570c74f99e112afdac1acd2ff"
SDIST_SHA256 = "aa08e04e08aaf974d4458def539dece0d28146d866a39da5639596f4921fd761"


def inventory(path, digest, read_manifest=False):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError(f"SHA-256 mismatch for {path}")
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:gz") as archive:
            files, directories, paths = [], set(), []
            for member in archive:
                _, _, name = member.name.partition("/")
                if member.isdir():
                    directories.add(name)
                elif member.isfile():
                    files.append(name)
                    if read_manifest and name == ".gitmodules":
                        config = configparser.ConfigParser(interpolation=None)
                        config.read_string(archive.extractfile(member).read().decode("utf-8"))
                        paths = [config[section]["path"] for section in config.sections()]
    return paths, files, directories


def membership(path, files, directories):
    return {"directoryEntry": path in directories,
            "regularFiles": sum(name.startswith(path + "/") for name in files)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository_archive", type=Path)
    parser.add_argument("sdist", type=Path)
    args = parser.parse_args()
    try:
        paths, repo_files, repo_dirs = inventory(args.repository_archive, REPOSITORY_SHA256, True)
        _, files, directories = inventory(args.sdist, SDIST_SHA256)
    except (OSError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"{error}\n")
    rows = [{"path": path, "repository": membership(path, repo_files, repo_dirs),
             "sdist": membership(path, files, directories)} for path in paths]
    print(json.dumps(rows, indent=2))


if __name__ == "__main__":
    main()
