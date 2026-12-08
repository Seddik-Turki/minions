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
