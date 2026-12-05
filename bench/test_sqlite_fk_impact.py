import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("survey-sqlite-fk-impact.py")


class TableReportTest(unittest.TestCase):
    def test_private_values_and_overlapping_constraints(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "db #1.sqlite"
            db = sqlite3.connect(path)
            db.executescript("""
                PRAGMA foreign_keys=OFF;
                CREATE TABLE p(id INTEGER PRIMARY KEY);
                CREATE TABLE "odd""ticket"(id TEXT PRIMARY KEY, a REFERENCES p, b REFERENCES p) WITHOUT ROWID;
                INSERT INTO "odd""ticket" VALUES ('private-ticket', 19283, 92713), ('ok', NULL, NULL);
                CREATE TABLE ordinary(id INTEGER PRIMARY KEY, a REFERENCES p, b REFERENCES p);
                INSERT INTO ordinary VALUES (0, 19283, 92713), (-142, 19283, NULL), (300, NULL, NULL);
                CREATE TABLE empty(id);
                CREATE VIEW v AS SELECT * FROM empty;
            """)
            db.close()
            original = path.read_bytes()
            def run(table, database=path):
                return subprocess.run([sys.executable, SCRIPT, "--database", database, "--table", table],
                                      capture_output=True, text=True)
            result = run('odd"ticket')
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {
                "tableRows": 2, "violations": 2, "byFailedConstraint": [{"id": 0, "count": 1}, {"id": 1, "count": 1}],
                "distinctAffectedRows": {"minimum": 1, "maximum": 2}})
            self.assertEqual(json.loads(run("empty").stdout)["distinctAffectedRows"], {"minimum": 0, "maximum": 0})
            ordinary = json.loads(run("ordinary").stdout)
            self.assertEqual(ordinary, {"tableRows": 3, "violations": 3,
                                       "byFailedConstraint": [{"id": 0, "count": 1}, {"id": 1, "count": 2}],
                                       "distinctAffectedRows": {"minimum": 2, "maximum": 2}})
            for name in ("v", "missing"):
                failed = run(name)
                self.assertEqual((failed.returncode, failed.stdout), (1, ""))
            missing = Path(temp) / "absent.sqlite"
            self.assertEqual(run("empty", missing).returncode, 1)
            self.assertFalse(missing.exists())
            self.assertEqual(path.read_bytes(), original)
