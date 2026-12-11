"""Locate a declared dependency in a packed npm installation without extracting files."""
import argparse
import hashlib
import json
from pathlib import PurePosixPath
import re
import tarfile

# Only installation manifests participate. A package may also ship example manifests.
INSTALLATION = re.compile(r"package(?:/node_modules/(?:@[^/]+/)?[^/]+)*/package\.json")


def unique_fields(pairs):
    fields = {}
    for key, value in pairs:
        if key in fields:
            raise ValueError(f"Repeated JSON field {key!r}")
        fields[key] = value
    return fields


def load_manifests(filename, expected_sha256=None, *, regular_members=None, manifest_digests=None):
    manifests = {}
    with open(filename, "rb") as raw:
        if expected_sha256 is not None:
            if not re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha256):
                raise ValueError("Expected a 64-digit SHA-256 hex digest")
            digest = hashlib.sha256()
            for chunk in iter(lambda: raw.read(1024 * 1024), b""):
                digest.update(chunk)
            if digest.hexdigest() != expected_sha256.lower():
                raise ValueError("Archive SHA-256 differs from the expected digest")
            raw.seek(0)
        with tarfile.open(fileobj=raw, mode="r|*") as archive:
            for member in archive:
                if regular_members is not None and member.isfile():
                    regular_members.add(member.name)
                if not INSTALLATION.fullmatch(member.name):
                    continue
                if not member.isfile() or member.name in manifests:
                    raise ValueError(f"Expected one regular manifest at {member.name}")
                try:
                    raw_manifest = archive.extractfile(member).read()
                    manifest = json.loads(raw_manifest, object_pairs_hook=unique_fields)
                except ValueError as error:
                    raise ValueError(f"{member.name}: {error}") from error
                if not isinstance(manifest, dict):
                    raise ValueError(f"Expected a manifest object at {member.name}")
                if manifest_digests is not None:
                    manifest_digests[member.name] = hashlib.sha256(raw_manifest).hexdigest()
                manifests[member.name] = manifest
    return manifests


def lookup(manifests, requester, dependency, include_optional=False, *, show_search_paths=False):
    if requester not in manifests:
        raise ValueError(f"Unknown requesting manifest: {requester}")
    manifest = manifests[requester]
    field = "dependencies"
    optional = manifest.get("optionalDependencies", {})
    if not isinstance(optional, dict):
        raise ValueError(f"Expected optionalDependencies to be an object at {requester}")
    if dependency in optional:
        if not include_optional:
            raise ValueError(f"{requester} declares {dependency} as optional; use --include-optional")
        field = "optionalDependencies"
    dependencies = manifest.get(field, {})
    if not isinstance(dependencies, dict) or dependency not in dependencies:
        searched = "dependencies or optionalDependencies" if include_optional else field
        raise ValueError(f"{requester} does not declare {dependency} in {searched}")
    parts = dependency.split("/")
    if (len(parts) != (2 if dependency.startswith("@") else 1)
            or any(part in {"", ".", ".."} or "\\" in part for part in parts)):
        raise ValueError(f"Invalid dependency name: {dependency}")
    search_paths = []
    for directory in PurePosixPath(requester).parents:
        if directory.name == "node_modules":
            continue
        path = str(directory / "node_modules" / dependency / "package.json")
        if show_search_paths:
            search_paths.append(path)
        if path in manifests:
            target = manifests[path]
            if not all(isinstance(target.get(field), str) for field in ("name", "version")):
                raise ValueError(f"Missing package name or version at {path}")
            result = {"requester": requester, "dependency": dependency,
                      "declared": dependencies[dependency], "manifest": path,
                      "name": target["name"], "version": target["version"]}
            if include_optional:
                result["declarationField"] = field
            if show_search_paths:
                result["searchPaths"] = search_paths
            return result
    raise ValueError(f"No bundled manifest found for {dependency} from {requester}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("requester", nargs="?", help="archive member path ending in package.json")
    parser.add_argument("dependency", nargs="?")
    parser.add_argument("--show-manifest-sha256", action="store_true",
                        help="include the SHA-256 of each resolved manifest's archived bytes")
    parser.add_argument("--find-manifest-sha256", metavar="HEX",
                        help="list all installation manifests with this digest in archive-path order")
    parser.add_argument("--expect-archive-sha256", metavar="HEX",
                        help="verify the complete archive bytes before resolving a citation")
    parser.add_argument("--include-optional", action="store_true",
                        help="also search optionalDependencies at each hop, preferring its declaration on overlap")
    parser.add_argument("--show-search-paths", action="store_true",
                        help="include the ordered candidate manifests through the resolved path at each hop")
    parser.add_argument("--follow", action="append", default=[], metavar="NAME",
                        help="follow a dependency from the preceding result; repeat for more hops")
    parser.add_argument("--expect-target-manifest", metavar="PATH",
                        help="require the final resolved manifest to match this exact archive member path")
    parser.add_argument("--expect-hop-manifest", action="append", metavar="PATH",
                        help="verify every resolved manifest; supply one archive path per hop in order")
    args = parser.parse_args()
    if args.find_manifest_sha256 is not None:
        if any((args.requester is not None, args.dependency is not None, args.follow, args.include_optional,
                args.show_search_paths, args.show_manifest_sha256, args.expect_target_manifest is not None,
                args.expect_hop_manifest)):
            parser.error("--find-manifest-sha256 takes only the archive and optional archive digest")
        if not re.fullmatch(r"[0-9a-fA-F]{64}", args.find_manifest_sha256):
            parser.error("--find-manifest-sha256 requires a 64-digit SHA-256 hex digest")
    elif args.requester is None or args.dependency is None:
        parser.error("dependency lookup requires a requester and dependency")
    names = [args.dependency, *args.follow]
    if args.expect_hop_manifest is not None and len(args.expect_hop_manifest) != len(names):
        parser.error("--expect-hop-manifest requires one path per dependency hop")
    try:
        digests = {} if args.show_manifest_sha256 or args.find_manifest_sha256 is not None else None
        manifests = load_manifests(args.archive, args.expect_archive_sha256, manifest_digests=digests)
        if args.find_manifest_sha256 is not None:
            wanted = args.find_manifest_sha256.lower()
            print(json.dumps(sorted(path for path, digest in digests.items() if digest == wanted)))
            return
        requester = args.requester
        hops = []
        for index, name in enumerate(names):
            hop = lookup(manifests, requester, name, args.include_optional, show_search_paths=args.show_search_paths)
            if args.show_manifest_sha256:
                hop["manifestSha256"] = digests[hop["manifest"]]
            hops.append(hop)
            requester = hop["manifest"]
            if args.expect_hop_manifest is not None:
                expected = args.expect_hop_manifest[index]
                if requester != expected:
                    raise ValueError(f"Hop {index + 1} ({name}): expected {expected!r}, resolved {requester!r}")
        if args.expect_target_manifest is not None and requester != args.expect_target_manifest:
            raise ValueError(f"Expected target manifest {args.expect_target_manifest!r}, resolved {requester!r}")
        result = hops if args.follow else hops[0]
    except (OSError, EOFError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    main()
