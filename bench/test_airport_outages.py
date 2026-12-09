import itertools
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch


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

    def test_compact_parity_checks_tail_and_length(self):
        rosters = {"A": ["x", "y", "z"], "B": ["x"], "C": ["y"]}
        bounds = replay["two_outage_bounds"]
        self.assertEqual(bounds(rosters, "A", bytes([4]), bytes([4])), ({"z"}, {"x", "y", "z"}))
        for parity in (0, 6, 132):
            with self.subTest(parity=parity), self.assertRaisesRegex(ValueError, "beyond both missing rosters"):
                bounds(rosters, "A", bytes([4]), bytes([parity]))
        for packet in (b"", bytes([4, 0])):
            with self.assertRaisesRegex(ValueError, "length"):
                bounds(rosters, "A", bytes([4]), packet)

    def test_corruption_at_an_unserved_key(self):
        keys = ["peer-only", "shared"]
        rosters = {"A": ["shared"], "B": keys, "C": []}
        recover = replay["recover_aligned"]
        for peer, expected in [(0, 0), (2, 1)]:
            # A flipped bit at the shared key still permits an alternative A flag.
            self.assertEqual(recover(keys, rosters, "A", {"B": bytes([peer]), "C": b""}, bytes([0])),
                             bytes([expected]))
            with self.assertRaisesRegex(ValueError, "peer-only.*outside the A schedule"):
                recover(keys, rosters, "A", {"B": bytes([peer | 1]), "C": b""}, bytes([0]))
        for bit in (0, 1):
            with self.assertRaisesRegex(ValueError, "surviving schedule"):
                replay["aligned_bounds"](["solo"], {"solo": {"B"}}, "B", bytes([bit]), bytes([1-bit]))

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


class RosterCatchUpTests(unittest.TestCase):
    def test_direct_update_skips_transient_membership(self):
        months = {m: {"C", "D"} for m in range(3, 13)}
        months.update({1: {"B", "A", "C"}, 2: set()})
        run = replay["roster_catch_up"]
        # Observe exactly the strings sent for tokenization, without a Node dependency.
        with patch.dict(run.__globals__, token_counts=self.check_packets):
            report = run({"EWR": months}, tokens=True)
        self.assertEqual({key: row["messages"] for key, row in report.items()},
                         {"requests": 55, "monthly": 275, "direct": 55, "replacement": 55})
        self.assertTrue(all(row["tokens"] == row["messages"] for row in report.values()))
        self.assertEqual(months[1], {"A", "B", "C"})
        self.assertEqual(months[2], set())

    def check_packets(self, groups):
        requests, monthly, direct, replacement = groups
        self.assertEqual(requests[0], '["EWR",1,3]\n')
        self.assertEqual(monthly[:2], ['[2,"EWR",["A","B","C"],[]]\n', '[3,"EWR",[],["C","D"]]\n'])
        self.assertEqual(direct[0], '["EWR",1,3,["A","B"],["D"]]\n')
        self.assertEqual(replacement[0], '[3,"EWR",["C","D"]]\n')
        self.assertEqual(direct[-1], '["EWR",10,12,[],[]]\n')
        return [[1] * len(rows) for rows in groups]
