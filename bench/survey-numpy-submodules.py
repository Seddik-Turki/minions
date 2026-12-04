"""Replay the NumPy 2.1.3 submodule inventory from two pinned release tarballs."""
import argparse
import configparser
import hashlib
import json
from pathlib import Path
import tarfile


REPOSITORY_SHA256 = "9e7d5911ea6b4979376f2c45fb619bbd1d23514570c74f99e112afdac1acd2ff"
SDIST_SHA256 = "aa08e04e08aaf974d4458def539dece0d28146d866a39da5639596f4921fd761"


def inventory(path, digest, read_manifest=False, compare_files=False):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError(f"SHA-256 mismatch for {path}")
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:gz") as archive:
            files, directories, paths = {}, set(), []
            for member in archive:
                _, _, name = member.name.partition("/")
                if member.isdir():
                    directories.add(name)
                elif member.isfile():
                    if name in files:
                        raise ValueError(f"Duplicate regular member: {name}")
                    files[name] = (member.mode, hashlib.file_digest(archive.extractfile(member), "sha256").digest()) if compare_files else None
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
    parser.add_argument("--compare-files", action="store_true",
                        help="compare shared regular members by payload and permission bits")
    args = parser.parse_args()
    try:
        paths, repo_files, repo_dirs = inventory(args.repository_archive, REPOSITORY_SHA256, True, args.compare_files)
        _, files, directories = inventory(args.sdist, SDIST_SHA256, compare_files=args.compare_files)
    except (OSError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"{error}\n")
    if args.compare_files:
        shared = files.keys() & repo_files.keys()
        added = files.keys() - repo_files.keys()
        print(json.dumps({
            "sharedRegularPaths": len(shared),
            "repositoryOnly": sorted(repo_files.keys() - files.keys()),
            "sdistOnly": len(added),
            "sdistOnlyOutsideSubmodules": sorted(name for name in added
                                                 if not any(name.startswith(p + "/") for p in paths)),
            "payloadChanges": sorted(name for name in shared if files[name][1] != repo_files[name][1]),
            "modeChanges": sorted(name for name in shared if files[name][0] != repo_files[name][0]),
            "sharedExecutableInBoth": sum(bool(files[name][0] & 0o111 and repo_files[name][0] & 0o111)
                                          for name in shared),
        }, indent=2))
        return
    rows = [{"path": path, "repository": membership(path, repo_files, repo_dirs),
             "sdist": membership(path, files, directories)} for path in paths]
    print(json.dumps(rows, indent=2))


if __name__ == "__main__":
    main()
