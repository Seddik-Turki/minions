"""Replay single-airport outages and bitmap handoffs on the pinned flights export."""
import argparse
import base64
import csv
import hashlib
import json
import subprocess
from collections import defaultdict
from datetime import date
from pathlib import Path

PIN = "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"

TOKENIZER = """
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const rows = JSON.parse(fs.readFileSync(0, 'utf8'));
console.log(JSON.stringify(rows.map(row => row.map(body => enc.encode(body).length))));
"""


def day_bit(month, day):
    return 1 << (date(2013, month, day) - date(2013, 1, 1)).days


def pack_bits(flags):
    body = bytearray((len(flags) + 7) // 8)
    for i, flag in enumerate(flags):
        if flag:
            body[i // 8] |= 1 << (i % 8)
    return bytes(body)

def unpack_bits(body, n):
    if len(body) != (n + 7) // 8 or int.from_bytes(body, "little") >> n:
        raise ValueError("Invalid bitmap length or padding")
    return [bool(body[i // 8] & (1 << (i % 8))) for i in range(n)]


def message(airport, kind, raw):
    encoded = base64.b64encode(raw).decode("ascii")
    body = json.dumps([airport, kind, encoded], separators=(",", ":")) + "\n"
    owner, label, payload = json.loads(body)
    assert (owner, label) == (airport, kind)
    assert base64.b64decode(payload, validate=True) == raw
    return body


def two_outage_bounds(rosters, survivor, surviving_packet, parity_packet):
    """Citywide matches forced or possible given parity, one reply and the schedules."""
    known = unpack_bits(surviving_packet, len(rosters[survivor]))
    certain = {key for key, bit in zip(rosters[survivor], known) if bit}
    possible = certain.copy()
    left, right = (roster for airport, roster in rosters.items() if airport != survivor)
    width = max(len(keys) for keys in rosters.values())
    if len(parity_packet) != (width + 7) // 8:
        raise ValueError("Invalid compact parity length")
    residual = int.from_bytes(parity_packet, "little") ^ int.from_bytes(surviving_packet, "little")
    if residual >> max(len(left), len(right)):
        raise ValueError("Compact parity contradicts the surviving reply beyond both missing rosters")
    for i in range(max(len(left), len(right))):
        odd = (residual >> i) & 1
        if i >= min(len(left), len(right)):
            if odd:
                key = (left if i < len(left) else right)[i]
                certain.add(key)
                possible.add(key)
            continue
        # Both assignments consistent with this XOR are possible independently of other slots.
        possible.update((left[i], right[i]))
        if odd and left[i] == right[i]:
            certain.add(left[i])
    return certain, possible


def aligned_bounds(city_roster, scheduled, survivor, surviving_packet, parity_packet):
    """Decode parity on common carrier-day coordinates and a compact surviving reply."""
    survivor_roster = [key for key in city_roster if survivor in scheduled[key]]
    local = {key for key, bit in zip(survivor_roster, unpack_bits(surviving_packet, len(survivor_roster))) if bit}
    certain = set(local)
    possible = set(local)
    for key, odd in zip(city_roster, unpack_bits(parity_packet, len(city_roster))):
        if scheduled[key] == {survivor} and odd != (key in local):
            raise ValueError(f"Aligned parity contradicts the surviving schedule at {key!r}")
        if odd:
            certain.add(key)
            possible.add(key)
        elif len(scheduled[key] - {survivor}) == 2:
            # With no observed match, two missing flags can both be zero or both be one.
            possible.add(key)
    return certain, possible


def recover_aligned(city_roster, rosters, offline, peers, parity_packet):
    if set(peers) != set(rosters) - {offline}:
        raise ValueError("Aligned recovery requires every surviving airport packet")
    residual = dict(zip(city_roster, unpack_bits(parity_packet, len(city_roster))))
    for peer, body in peers.items():
        for key, bit in zip(rosters[peer], unpack_bits(body, len(rosters[peer]))):
            residual[key] ^= bit
    restored = pack_bits([residual.pop(key) for key in rosters[offline]])
    for key, bit in residual.items():
        if bit:
            raise ValueError(f"Aligned parity implies a flag at {key!r} outside the {offline} schedule")
    return restored


def token_counts(rows):
    output = subprocess.check_output(["node", "-e", TOKENIZER], input=json.dumps(rows), text=True)
    return json.loads(output)


def parity_study(bitmaps, scheduled, flagged, tokens=False):
    # Little-endian conversion pads the high end of shorter airport packets with zeros.
    width = max(map(len, bitmaps.values()))
    parity = 0
    for body in bitmaps.values():
        parity ^= int.from_bytes(body, "little")
    parity_packet = parity.to_bytes(width, "little")
    city_roster = sorted(scheduled)
    truth = {key for key in city_roster if flagged[key]}
    city_packet = pack_bits([key in truth for key in city_roster])
    if {key for key, bit in zip(city_roster, unpack_bits(city_packet, len(city_roster))) if bit} != truth:
        raise ValueError("Citywide cache failed to reproduce the full scan")

    peer_bytes = {}
    for offline in sorted(bitmaps):
        recovered = int.from_bytes(parity_packet, "little")
        known_matches = set()
        peer_bytes[offline] = 0
        for airport, body in bitmaps.items():
            if airport == offline:
                continue
            recovered ^= int.from_bytes(body, "little")
            peer_bytes[offline] += len(body)
            roster = [key for key in city_roster if airport in scheduled[key]]
            known_matches.update(key for key, bit in zip(roster, unpack_bits(body, len(roster))) if bit)
        roster = [key for key in city_roster if offline in scheduled[key]]
        restored = recovered.to_bytes((len(roster) + 7) // 8, "little")
        known_matches.update(key for key, bit in zip(roster, unpack_bits(restored, len(roster))) if bit)
        if restored != bitmaps[offline] or known_matches != truth:
            raise ValueError(f"Parity recovery failed for {offline}")
    rosters = {airport: [key for key in city_roster if airport in scheduled[key]] for airport in bitmaps}
    aligned_packet = pack_bits([len(flagged[key]) % 2 for key in city_roster])
    for offline in bitmaps:
        peers = {peer: body for peer, body in bitmaps.items() if peer != offline}
        restored = recover_aligned(city_roster, rosters, offline, peers, aligned_packet)
        if restored != bitmaps[offline]:
            raise ValueError(f"Aligned parity recovery failed for {offline}")
    retry_bodies = {}
    aligned_outages = {}
    double_outages = {}
    for survivor, body in bitmaps.items():
        certain, possible = two_outage_bounds(rosters, survivor, body, parity_packet)
        if not certain <= truth <= possible:
            raise ValueError(f"Double-outage bounds exclude the full scan with {survivor} available")
        unknown = possible - certain
        double_outages[survivor] = {"confirmedMatch": len(certain), "confirmedZero": len(city_roster) - len(possible),
                                    "unresolved": len(unknown), "firstUnresolved": min(unknown, default=None)}
        aligned_certain, aligned_possible = aligned_bounds(city_roster, scheduled, survivor, body, aligned_packet)
        if not aligned_certain <= truth <= aligned_possible:
            raise ValueError(f"Aligned parity bounds exclude the full scan with {survivor} available")
        aligned_unknown = aligned_possible - aligned_certain
        retries = {}
        for returning, roster in rosters.items():
            if returning == survivor:
                continue
            # The request uses the returning worker's public schedule order.
            request = pack_bits([key in aligned_unknown for key in roster])
            requested = [key for key, bit in zip(roster, unpack_bits(request, len(roster))) if bit]
            if set(requested) != aligned_unknown:
                raise ValueError("Returning airport cannot answer every unresolved key")
            local_flags = dict(zip(roster, unpack_bits(bitmaps[returning], len(roster))))
            reply = pack_bits([local_flags[key] for key in requested])
            result = aligned_certain.union(key for key, bit in zip(requested, unpack_bits(reply, len(requested))) if bit)
            if result != truth:
                raise ValueError(f"Selective retry failed with {returning} returning to {survivor}")
            # Both workers can derive this reply order before any flags arrive.
            missing_peer, = rosters.keys() - {survivor, returning}
            shared = [key for key in roster if missing_peer in scheduled[key]]
            shared_reply = pack_bits([local_flags[key] for key in shared])
            decoded = dict(zip(shared, unpack_bits(shared_reply, len(shared))))
            recovered = aligned_certain.union(key for key in aligned_unknown if decoded[key])
            if recovered != truth:
                raise ValueError(f"Shared-schedule retry failed with {returning} returning to {survivor}")
            retries[returning] = {"requestBitmapBytes": len(request), "replyBitmapBytes": len(reply),
                                  "fullReplyBytes": len(bitmaps[returning]), "sharedRosterKeys": len(shared),
                                  "sharedRosterReplyBytes": len(shared_reply)}
            if tokens:
                full_request = json.dumps([returning, "flat"], separators=(",", ":")) + "\n"
                shared_request = json.dumps([returning, "shared", missing_peer], separators=(",", ":")) + "\n"
                retry_bodies[survivor, returning] = [
                    full_request, message(returning, "flat", bitmaps[returning]),
                    shared_request, message(returning, "shared", shared_reply),
                    message(returning, "select", request), message(returning, "selected", reply)]
        aligned_outages[survivor] = {
            "confirmedMatch": len(aligned_certain), "confirmedZero": len(city_roster) - len(aligned_possible),
            "unresolved": len(aligned_unknown), "newlySettled": len(unknown - aligned_unknown),
            "newlyUnresolved": len(aligned_unknown - unknown), "retryByReturningAirport": retries}
    if tokens:
        for (survivor, returning), counts in zip(retry_bodies, token_counts(list(retry_bodies.values())), strict=True):
            retry = aligned_outages[survivor]["retryByReturningAirport"][returning]
            retry["tokens"] = {name: {"request": counts[i], "reply": counts[i + 1]}
                               for name, i in (("full", 0), ("shared", 2), ("selected", 4))}
    return {"flatCacheBytes": sum(map(len, bitmaps.values())), "parityCacheBytes": len(parity_packet),
            "citywideCacheBytes": len(city_packet), "peerReplyBytes": peer_bytes, "twoOfflineBySurvivingAirport": double_outages,
            "alignedParityCacheBytes": len(aligned_packet), "alignedTwoOfflineBySurvivingAirport": aligned_outages}


def roster_catch_up(rosters, tokens):
    def body(*fields):
        return json.dumps(fields, separators=(",", ":")) + "\n"

    def patch(before, after):
        return sorted(before - after), sorted(after - before)

    messages = {name: [] for name in ("requests", "monthly", "direct", "replacement")}
    for airport, months in sorted(rosters.items()):
        for start in range(1, 11):
            for end in range(start + 2, 13):
                messages["requests"].append(body(airport, start, end))
                held = months[start].copy()
                for month in range(start + 1, end + 1):
                    packet = body(month, airport, *patch(months[month - 1], months[month]))
                    messages["monthly"].append(packet)
                    _, _, drop, add = json.loads(packet)
                    held.difference_update(drop)
                    held.update(add)
                packet = body(airport, start, end, *patch(months[start], months[end]))
                messages["direct"].append(packet)
                origin, base, target, drop, add = json.loads(packet)
                restored = (rosters[origin][base] - set(drop)) | set(add)
                replacement = body(end, airport, sorted(months[end]))
                messages["replacement"].append(replacement)
                if not held == restored == set(json.loads(replacement)[2]) == rosters[origin][target]:
                    raise ValueError(f"Roster recovery failed for {airport} months {start} to {end}")
    report = {name: {"messages": len(rows)} for name, rows in messages.items()}
    if tokens:
        for name, counts in zip(messages, token_counts(list(messages.values())), strict=True):
            report[name]["tokens"] = sum(counts)
    return report


def replay(path, tokens, parity=False, catch_up=False):
    with path.open("rb") as source:
        digest = hashlib.sha256()
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != PIN:
        raise ValueError("Expected the pinned nycflights13 flights.csv (SHA-256 " + PIN + ")")
    rosters = defaultdict(lambda: defaultdict(set))
    scheduled, flagged = defaultdict(set), defaultdict(set)
    with path.open(encoding="utf-8", newline="") as source:
        for row in csv.DictReader(source):
            key = (row["carrier"], int(row["month"]), int(row["day"]))
            if catch_up:
                rosters[row["origin"]][key[1]].add(row["dest"])
            scheduled[key].add(row["origin"])
            if row["arr_delay"] == "":
                flagged[key].add(row["origin"])
    masks = {origin: 0 for origin in ("EWR", "JFK", "LGA")}
    for (_, month, day), origins in flagged.items():
        for origin in origins:
            masks[origin] |= day_bit(month, day)
    packets = {origin: mask.to_bytes(46, "little") for origin, mask in masks.items()}
    report = {"carrierDays": len(scheduled), "withMissingDelay": len(flagged), "airports": {}}
    bodies = []
    flat_packets = {}
    for airport in sorted(packets):
        airport_mask = int.from_bytes(packets[airport], "little")
        found = safe_zero = retry = false_zero = cleared = 0
        example = None
        for key in sorted(scheduled):
            if flagged[key] - {airport}:
                found += 1
            elif airport not in scheduled[key]:
                safe_zero += 1
            else:
                retry += 1
                if not (airport_mask & day_bit(key[1], key[2])):
                    cleared += 1
                    assert airport not in flagged[key]
                if airport in flagged[key]:  # Full-scan truth, consulted only after classifying.
                    false_zero += 1
                    if example is None:
                        example = key
        assert found + safe_zero + retry == len(scheduled)
        roster = sorted(key for key, origins in scheduled.items() if airport in origins)
        local = {key for key in roster if airport in flagged[key]}
        flat = pack_bits([key in local for key in roster])
        if parity:
            flat_packets[airport] = flat
        # Worker sends the remaining flags only for dates with at least one local match.
        daily = packets[airport]
        active_dates = {key[1:] for key in local}
        residual = pack_bits([key in local for key in roster if key[1:] in active_dates])

        # Coordinator derives the reduced roster from the first packet and its schedule.
        day_flags = unpack_bits(daily, 365)
        flagged_dates = {date.fromordinal(date(2013, 1, 1).toordinal() + i)
                         for i, bit in enumerate(day_flags) if bit}
        reduced = [key for key in roster if date(2013, key[1], key[2]) in flagged_dates]
        recovered = {key for key, bit in zip(reduced, unpack_bits(residual, len(reduced))) if bit}
        direct = {key for key, bit in zip(roster, unpack_bits(flat, len(roster))) if bit}
        assert direct == recovered == local
        visible = {key for key in scheduled if flagged[key] - {airport}}
        exact = {key for key in scheduled if flagged[key]}
        assert visible | recovered == exact
        report["airports"][airport] = {
            "found": found, "zeroFromRoster": safe_zero, "unresolved": retry,
            "falseZeros": false_zero, "clearedBySummary": cleared, "stillUnresolved": retry - cleared,
            "firstFalseZero": example, "rosterSize": len(roster), "reducedSize": len(reduced),
            "flatBytes": len(flat), "dailyBytes": len(daily), "residualBytes": len(residual),
            "joinedBytes": len(daily) + len(residual)
        }
        if tokens:
            bodies.append([message(airport, "flat", flat), message(airport, "daily", daily),
                           message(airport, "residual", residual), message(airport, "both", daily + residual)])
    if tokens:
        for airport, counts in zip(sorted(packets), token_counts(bodies), strict=True):
            report["airports"][airport]["tokens"] = dict(zip(["flat","daily","residual","joined"],counts,strict=True))
            report["airports"][airport]["tokens"]["separate"] = counts[1] + counts[2]
    if parity:
        report["parity"] = parity_study(flat_packets, scheduled, flagged, tokens)
    if catch_up:
        report["rosterCatchUp"] = roster_catch_up(rosters, tokens)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--tokens", action="store_true", help="Also count each JSON reply with js-tiktoken o200k_base")
    parser.add_argument("--parity", action="store_true", help="Compare cache sizes and replay single- and double-airport outages")
    parser.add_argument("--roster-catch-up", action="store_true", help="Replay monthly updates, direct updates and full roster replacements")
    args = parser.parse_args()
    try:
        print(json.dumps(replay(args.csv, args.tokens, args.parity, args.roster_catch_up), indent=2))
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"{exc}\n")
