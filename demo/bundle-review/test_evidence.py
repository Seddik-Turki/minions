"""Regression checks for grouped Webpack stats, using only synthetic records."""
import unittest

from evidence import evidence


class ModuleEvidenceTest(unittest.TestCase):
    def test_collapsed_group_is_not_a_module(self):
        group = {"name": "./src/", "type": "modules by path", "filteredChildren": 3, "size": 1200}
        with self.assertRaisesRegex(ValueError, "not found in listed module records"):
            evidence({"modules": [group]}, "stats.json", "./src/", True)

    def test_visible_descendant_joins_only_in_its_compilation(self):
        module = {"name": "target", "chunks": [0], "size": 24}
        group = {"type": "modules by path", "name": "group", "children": [module]}
        child = {"modules": [group], "assets": [{"name": "child.js", "size": 70, "chunks": [0]}]}
        stats = {"assets": [{"name": "parent.js", "size": 400, "chunks": [0]}], "children": [child]}
        rows = evidence(stats, "stats.json", "target", True)
        self.assertEqual([row["asset"] for row in rows if "asset" in row], ["child.js"])
        self.assertIn("import reasons missing or filtered", [row.get("status") for row in rows])

    def test_chunk_only_record_keeps_membership_separate_from_explicit_ids(self):
        chunk = {"id": 2, "modules": [{"name": "target", "size": 10}]}
        stats = {"chunks": [chunk], "assets": [{"name": "bundle.js", "size": 60, "chunks": [2]}]}
        rows = evidence(stats, "stats.json", "target", True)
        self.assertEqual(next(row["listedInChunk"] for row in rows if "module" in row), 2)
        self.assertFalse(any("asset" in row for row in rows))
        chunk["modules"][0]["chunks"] = [2]
        rows = evidence(stats, "stats.json", "target", True)
        self.assertEqual([row["asset"] for row in rows if "asset" in row], ["bundle.js"])
        stats["modules"] = chunk["modules"]
        rows = evidence(stats, "stats.json", "target", True)
        self.assertEqual(sum("module" in row for row in rows), 1)
        self.assertFalse(any("listedInChunk" in row for row in rows))


if __name__ == "__main__":
    unittest.main()
