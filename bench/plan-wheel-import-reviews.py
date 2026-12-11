"""Plan reviews of import target digests across two wheel snapshots."""
import argparse
import ast
import base64
from collections import defaultdict, deque
from hashlib import sha256
from importlib.util import resolve_name
from io import BytesIO
from pathlib import Path
import json
import re
import sys
from zipfile import BadZipFile, ZipFile


def import_specs(tree, named_submodules, absolute_imports):
    specs = set()
    for node in ast.walk(tree):
        if absolute_imports and isinstance(node, ast.Import):
            specs.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and (node.level or absolute_imports):
            base = "." * node.level + (node.module or "")
            specs.add(base)
            if named_submodules:
                prefix = base + "." if node.module else base
                specs.update(prefix + alias.name for alias in node.names if alias.name != "*")
    return specs


def snapshot(wheel, package, parsed, named_submodules=False, absolute_imports=False, parent_initializers=False, *, content_only=False):
    inventory, reverse = {}, defaultdict(set)
    with ZipFile(wheel) as archive:
        for member in archive.infolist():
            path = member.filename
            if not path.startswith(package + "/") or not path.endswith(".py"):
                continue
            if path in inventory:
                raise ValueError(f"Repeated Python member: {path}")
            data = archive.read(member)
            digest = sha256(data).digest()
            inventory[path] = digest
            if content_only:
                continue
            if (digest, named_submodules, absolute_imports) not in parsed:
                try:
                    tree = ast.parse(data, filename=path)
                except (ValueError, SyntaxError) as error:
                    raise ValueError(f"Cannot parse {path}: {error}") from error
                parsed[digest, named_submodules, absolute_imports] = import_specs(tree, named_submodules, absolute_imports)
    if content_only:
        return inventory, reverse
    for path, digest in inventory.items():
        owner = ".".join(path.split("/")[:-1])
        for spec in parsed[digest, named_submodules, absolute_imports]:
            try:
                base = resolve_name(spec, owner).replace(".", "/")
            except ImportError as error:
                raise ValueError(f"Cannot resolve {spec!r} in {path}") from error
            targets = [target for target in (base + ".py", base + "/__init__.py") if target in inventory]
            if parent_initializers and targets:
                parent = base.rpartition("/")[0]
                while parent:
                    initializer = parent + "/__init__.py"
                    if initializer in inventory:
                        targets.append(initializer)
                    parent = parent.rpartition("/")[0]
            for target in targets:
                if target != path:
                    reverse[target].add(path)
    return inventory, reverse


def callers(reverse, changes, transitive):
    next_hop = {}
    pending = deque(sorted(changes))
    while pending:
        target = pending.popleft()
        for caller in sorted(reverse.get(target, ())):
            if caller not in changes and caller not in next_hop:
                next_hop[caller] = target
                if transitive:
                    pending.append(caller)
    return next_hop


def explain_member(member, old, new, changed, before_hops, after_hops):
    if member not in old and member not in new:
        raise ValueError(f"Unknown Python member: {member}")
    paths = []
    for snapshot_name, inventory, hops in (("after", new, after_hops), ("before", old, before_hops)):
        if member not in inventory:
            continue
        chain = [member]
        while chain[-1] in hops:
            chain.append(hops[chain[-1]])
        if chain[-1] in changed:
            paths.append((snapshot_name, chain))
    if not paths:
        return {"member": member, "status": "reusable"}
    snapshot_name, chain = min(paths, key=lambda item: len(item[1]))
    target = chain[-1]
    reason = "modified"
    if target not in old:
        reason = "added"
    elif target not in new:
        reason = "removed"
    return {"member": member, "status": "affectedImporter" if len(chain) > 1 else reason,
            "snapshot": snapshot_name, "chain": chain, "targetChange": reason}


def forward_edges(reverse):
    dependencies = defaultdict(list)
    for target, importers in reverse.items():
        for importer in importers:
            dependencies[importer].append(target)
    return dependencies


def dependency_report(root, dependencies, inventory, transitive):
    pending = [root]
    report = {}
    while pending:
        for target in dependencies.get(pending.pop(), ()):
            if target != root and target not in report:
                report[target] = inventory[target].hex()
                if transitive:
                    pending.append(target)
    return report


def report_payload(member, entries):
    return {"member": member, "changes": [
        {"path": path, "before": prior, "after": latest}
        for path, prior, latest in entries]}


def report_digest(report):
    canonical = json.dumps(report, separators=(",", ":")).encode("ascii") + b"\n"
    return sha256(canonical).digest()


def plan(before, after, package, transitive=False, explain=None, report_delta=None, shared_deltas=False, shard=None, named_submodules=False, report_digests=False, requested_members=None, digest_encoding=None, absolute_imports=False, parent_initializers=False, group_reports=False, added_path_sources=False):
    if group_reports and not shared_deltas:
        raise ValueError("--group-reports requires --shared-deltas")
    if digest_encoding is not None:
        if not report_digests or digest_encoding not in ("hex", "base64"):
            raise ValueError("--digest-encoding requires --report-digests and either hex or base64")
    if not package.isidentifier():
        raise ValueError("Expected a top-level Python package name")
    if shard is not None:
        if not (shared_deltas or report_digests):
            raise ValueError("--shard requires --shared-deltas or --report-digests")
        worker, count = shard
        if not 1 <= worker <= count:
            raise ValueError("Expected 1 <= worker number <= worker count")
    if requested_members is not None:
        if not shared_deltas:
            raise ValueError("--members-file requires --shared-deltas")
        if not isinstance(requested_members, list) or not all(isinstance(p, str) for p in requested_members):
            raise ValueError("Expected a JSON array of importer paths")
        if len(set(requested_members)) != len(requested_members):
            raise ValueError("Repeated importer in request")
    parsed = {}
    old, previous = snapshot(before, package, parsed, named_submodules, absolute_imports, parent_initializers, content_only=added_path_sources)
    new, current = snapshot(after, package, parsed, named_submodules, absolute_imports, parent_initializers, content_only=added_path_sources)
    if not (new or old):
        raise ValueError(f"No Python members found for {package!r} in either wheel")
    if added_path_sources:
        sources = defaultdict(list)
        for path in sorted(old):
            sources[old[path]].append(path)
        return {path: sources.get(new[path], []) for path in sorted(new.keys() - old.keys())}
    if report_delta is not None or shared_deltas or report_digests:
        before_edges = forward_edges(previous)
        after_edges = forward_edges(current)

        def changes_for(member):
            left = dependency_report(member, before_edges, old, transitive)
            right = dependency_report(member, after_edges, new, transitive)
            return [(p, left.get(p), right.get(p)) for p in sorted(left.keys() | right.keys())
                    if left.get(p) != right.get(p)]

        if report_delta is not None:
            if report_delta not in old and report_delta not in new:
                raise ValueError(f"Unknown Python member: {report_delta}")
            return report_payload(report_delta, changes_for(report_delta))
    changed = {p for p in old.keys() | new.keys() if old.get(p) != new.get(p)}
    before_hops = callers(previous, changed, transitive)
    after_hops = callers(current, changed, transitive)
    if explain is not None:
        return explain_member(explain, old, new, changed, before_hops, after_hops)
    affected = before_hops.keys() | after_hops.keys()
    if shared_deltas or report_digests:
        indices, by_member = {}, {}
        members = sorted(affected)
        if shard is not None:
            size, extra = divmod(len(members), count)
            start = (worker - 1) * size + min(worker - 1, extra)
            members = members[start:start + size + int(worker <= extra)]
        if requested_members is not None:
            missing = set(requested_members).difference(members)
            if missing:
                raise ValueError(f"Importer outside report roster: {min(missing)}")
            members = sorted(requested_members)
        for member in members:
            entries = changes_for(member)
            if not entries:
                if requested_members is not None:
                    raise ValueError(f"Importer has no changed report entries: {member}")
                continue
            if report_digests:
                digest = report_digest(report_payload(member, entries))
                by_member[member] = base64.b64encode(digest).decode("ascii") if digest_encoding == "base64" else digest.hex()
            else:
                by_member[member] = [indices.setdefault(entry, len(indices)) for entry in entries]
        if group_reports:
            groups = defaultdict(list)
            for member, references in by_member.items():
                groups[tuple(references)].append(member)
            return [list(indices), list(groups.items())]
        return by_member if report_digests else [list(indices), by_member]
    return {"addedOrModified": sorted(changed & new.keys()), "removed": sorted(old.keys() - new.keys()),
            "affectedImporters": sorted(affected)}


def report_page(report, offset, limit):
    changes = report["changes"]
    if not 0 <= offset <= len(changes):
        raise ValueError(f"Expected a report offset between 0 and {len(changes)}")
    page = {"member": report["member"], "reportSha256": report_digest(report).hex(),
            "offset": offset, "total": len(changes), "changes": []}
    size = len(json.dumps(page, separators=(",", ":"))) + 1
    for entry in changes[offset:]:
        needed = size + len(json.dumps(entry, separators=(",", ":"))) + bool(page["changes"])
        if needed > limit:
            if not page["changes"]:
                raise ValueError(f"First remaining change requires {needed} bytes (limit {limit})")
            break
        page["changes"].append(entry)
        size = needed
    return page


def verified_wheel(path, digest, label):
    data = Path(path).read_bytes()
    if sha256(data).hexdigest() != digest.lower():
        raise ValueError(f"{label} wheel SHA-256 differs from the expected digest")
    return BytesIO(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before")
    parser.add_argument("after")
    parser.add_argument("--package", required=True)
    parser.add_argument("--transitive", action="store_true")
    parser.add_argument("--parent-initializers", action="store_true",
                        help="Include existing parent package initializers of resolved import targets")
    parser.add_argument("--absolute-imports", action="store_true",
                        help="Also track absolute imports resolving to files in the selected package")
    parser.add_argument("--named-submodules", action="store_true",
                        help="Include wheel files matching names imported from a tracked base")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--added-path-sources", action="store_true",
                      help="For each new Python path, list all previous package paths with the same member SHA-256")
    mode.add_argument("--report-delta", metavar="MEMBER", help="List changed dependency report entries and digests")
    mode.add_argument("--report-digests", action="store_true",
                      help="Map each affected importer to the SHA-256 of its canonical report delta")
    mode.add_argument("--shared-deltas", action="store_true",
                      help="Share changed report entries across affected unchanged importers")
    mode.add_argument("--explain", metavar="MEMBER", help="Show one shortest dependency chain to a change")
    parser.add_argument("--shard", nargs=2, type=int, metavar=("WORKER", "COUNT"),
                        help="Export one contiguous share of sorted affected importers (workers start at 1)")
    parser.add_argument("--digest-encoding", choices=("hex", "base64"),
                        help="Encoding for --report-digests values (default: hex)")
    parser.add_argument("--group-reports", action="store_true",
                        help="With --shared-deltas, emit each ordered reference list once with its importer paths")
    parser.add_argument("--members-file", metavar="JSON",
                        help="Return shared deltas only for the listed importer paths")
    paging = parser.add_mutually_exclusive_group()
    paging.add_argument("--page-if-needed", action="store_true",
                        help="Return the first page when a full report delta exceeds the byte limit")
    paging.add_argument("--report-offset", type=int, metavar="INDEX",
                        help="Page --report-delta from a zero-based offset under --max-reply-bytes")
    parser.add_argument("--max-reply-bytes", type=int, metavar="N",
                        help="Limit a shared-delta packet, full report delta, or report page including its final LF")
    parser.add_argument("--expect-report-sha256", metavar="HEX",
                        help="Require this canonical full-report digest before emitting any part of a report delta")
    parser.add_argument("--expect-wheel-sha256", nargs=2, metavar=("BEFORE", "AFTER"),
                        help="Require these SHA-256 digests for the complete before and after wheel archives")
    args = parser.parse_args()
    if args.expect_wheel_sha256 and not all(re.fullmatch(r"[0-9A-Fa-f]{64}", d) for d in args.expect_wheel_sha256):
        parser.error("--expect-wheel-sha256 requires two 64-digit hexadecimal digests")
    if args.expect_report_sha256 is not None:
        if args.report_delta is None or not re.fullmatch(r"[0-9A-Fa-f]{64}", args.expect_report_sha256):
            parser.error("--expect-report-sha256 requires --report-delta and a 64-digit hexadecimal digest")
    if (args.page_if_needed or args.report_offset is not None) and (args.report_delta is None or args.max_reply_bytes is None):
        parser.error("Report paging requires --report-delta and --max-reply-bytes")
    if args.max_reply_bytes is not None:
        if (not args.shared_deltas and args.report_delta is None) or args.max_reply_bytes < 0:
            parser.error("--max-reply-bytes requires a nonnegative limit with --shared-deltas or --report-delta")
    try:
        requested = None
        if args.members_file is not None:
            with open(args.members_file, encoding="utf-8-sig") as source:
                requested = json.load(source)
            if requested is None:
                raise ValueError("Expected a JSON array of importer paths")
        before, after = args.before, args.after
        if args.expect_wheel_sha256:
            before = verified_wheel(before, args.expect_wheel_sha256[0], "Before")
            after = verified_wheel(after, args.expect_wheel_sha256[1], "After")
        result = plan(before, after, args.package, args.transitive,
                      args.explain, args.report_delta, args.shared_deltas, args.shard, args.named_submodules, args.report_digests, requested, args.digest_encoding, args.absolute_imports, args.parent_initializers, args.group_reports,
                      added_path_sources=args.added_path_sources)
        if args.expect_report_sha256 is not None and report_digest(result).hex() != args.expect_report_sha256.lower():
            raise ValueError("Full report SHA-256 differs from the expected digest")
        if args.report_offset is not None:
            result = report_page(result, args.report_offset, args.max_reply_bytes)
        body = json.dumps(result, separators=(",", ":"))
        if args.shared_deltas or args.max_reply_bytes is not None:
            packet = body.encode("utf-8") + b"\n"
            if args.page_if_needed and len(packet) > args.max_reply_bytes and result["changes"]:
                page = report_page(result, 0, args.max_reply_bytes)
                packet = json.dumps(page, separators=(",", ":")).encode("ascii") + b"\n"
            if args.max_reply_bytes is not None and len(packet) > args.max_reply_bytes:
                raise ValueError(f"Worker packet requires {len(packet)} bytes (limit {args.max_reply_bytes})")
            sys.stdout.buffer.write(packet)
        else:
            print(body)
    except (OSError, BadZipFile, ValueError) as error:
        parser.exit(1, f"{error}\n")
