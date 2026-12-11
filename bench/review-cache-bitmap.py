"""Exchange cached content-review keys against a shared SHA-256 inventory."""
import argparse
import base64
import hashlib
import json
import re
import sys
from pathlib import Path


def keys(values):
    if not isinstance(values, list) or any(not isinstance(v, str) or not re.fullmatch("[0-9a-f]{64}", v)
                                           for v in values):
        raise ValueError("Expected an array of lowercase SHA-256 strings")
    if len(set(values)) != len(values):
        raise ValueError("Repeated SHA-256 in inventory")
    return sorted(values)


def identity(roster, scope):
    if not isinstance(scope, str) or not scope.strip():
        raise ValueError("Expected a nonempty review scope")
    tag = scope.encode("utf-8")
    return hashlib.sha256(b"review-bitmap-v1\0" + len(tag).to_bytes(8, "big") + tag
                          + b"".join(bytes.fromhex(k) for k in roster)).hexdigest()


def encode(inventory, scope, available):
    roster = keys(inventory)
    retained = set(keys(available))
    mask = bytearray((len(roster) + 7) // 8)
    for i, key in enumerate(roster):
        if key in retained:
            mask[i // 8] |= 1 << (i % 8)
    return [identity(roster, scope), base64.b64encode(mask).decode("ascii")]


def read_mask(packet, expected_id, count):
    if not isinstance(packet, list) or len(packet) != 2 or packet[0] != expected_id:
        raise ValueError("Review scope or inventory digest differs")
    if not isinstance(packet[1], str):
        raise ValueError("Expected a Base64 bitmap")
    mask = base64.b64decode(packet[1], validate=True)
    if len(mask) != (count + 7) // 8 or (count % 8 and mask[-1] >> (count % 8)):
        raise ValueError("Invalid bitmap length or padding bits")
    return mask


def decode(inventory, scope, packet):
    roster = keys(inventory)
    mask = read_mask(packet, identity(roster, scope), len(roster))
    return [k for i, k in enumerate(roster) if mask[i // 8] & (1 << (i % 8))]


def missing(inventory, scope, target, packets):
    roster = keys(inventory)
    target = keys(target)
    expected_id = identity(roster, scope)
    covered = bytearray((len(roster) + 7) // 8)
    for packet in packets:
        for i, value in enumerate(read_mask(packet, expected_id, len(roster))):
            covered[i] |= value
    available = {k for i, k in enumerate(roster) if covered[i // 8] & (1 << (i % 8))}
    return [k for k in target if k not in available]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["encode", "decode", "missing"])
    parser.add_argument("inventory", type=Path, help="JSON array of shared SHA-256 content keys")
    parser.add_argument("input", type=Path, help="cached keys (encode), announcement (decode), or target keys (missing)")
    parser.add_argument("--scope", required=True, help="shared review definition and version")
    parser.add_argument("--packet", type=Path, action="append", default=[],
                        help="worker announcement for missing mode; repeat for each available worker")
    args = parser.parse_args()
    if args.packet and args.mode != "missing":
        parser.error("--packet requires missing mode")
    try:
        inventory = json.loads(args.inventory.read_text(encoding="utf-8-sig"))
        value = json.loads(args.input.read_text(encoding="utf-8-sig"))
        if args.mode == "missing":
            packets = (json.loads(path.read_text(encoding="utf-8-sig")) for path in args.packet)
            result = missing(inventory, args.scope, value, packets)
        else:
            action = encode if args.mode == "encode" else decode
            result = action(inventory, args.scope, value)
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
    sys.stdout.buffer.write((json.dumps(result, separators=(",", ":")) + "\n").encode())


if __name__ == "__main__":
    main()
