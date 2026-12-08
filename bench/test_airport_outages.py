import itertools
import runpy
import unittest
from pathlib import Path


replay = runpy.run_path(str(Path(__file__).with_name("replay-airport-outages.py")))


class TwoOutageTests(unittest.TestCase):
    def test_bounds_over_every_indistinguishable_completion(self):
        rosters = {"A": ["a", "b", "d"], "B": ["a", "c"], "C": ["b", "d"]}
        for survivor in rosters:
            worlds = {}
            for flags in itertools.product((False, True), repeat=7):
                offset = parity = 0
                matches = set()
                for airport, keys in rosters.items():
                    local = flags[offset:offset + len(keys)]
                    offset += len(keys)
                    bits = sum(int(bit) << i for i, bit in enumerate(local))
                    parity ^= bits
                    if airport == survivor:
                        surviving_byte = bytes([bits])
                    matches.update(key for key, bit in zip(keys, local) if bit)
                worlds.setdefault((surviving_byte, bytes([parity])), []).append(matches)
            for (body, parity_packet), consistent in worlds.items():
                result = replay["two_outage_bounds"](rosters, survivor, body, parity_packet)
                self.assertEqual(result, (set.intersection(*consistent), set.union(*consistent)))

    def test_aligned_parity_with_all_schedule_and_flag_combinations(self):
        airports = {"A", "B", "C"}
        for count in (1, 2, 3):
            for serving in itertools.combinations(sorted(airports), count):
                for survivor in airports:
                    worlds = {}
                    for flags in itertools.product((0, 1), repeat=count):
                        observed = bytes([flags[serving.index(survivor)]]) if survivor in serving else b""
                        parity = bytes([sum(flags) % 2])
                        worlds.setdefault((observed, parity), []).append(any(flags))
                    for (packet, parity), truth in worlds.items():
                        certain, possible = replay["aligned_bounds"](
                            ["day"], {"day": set(serving)}, survivor, packet, parity)
                        self.assertEqual(("day" in certain, "day" in possible), (all(truth), any(truth)))
