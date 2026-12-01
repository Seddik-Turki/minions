"""Build clean three-way merges and check capacity and retry contracts in all four states."""
import json
from pathlib import Path
import subprocess
import tempfile


def config(workers, batch, retries=2):
    return {"retries": retries, "workers": workers, "queue": "reports", "ordered": True,
            "batch_size": batch, "max_in_flight": 24}


def replay():
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        for name, new_batch, left_retries in [("A", 8, 2), ("B", 6, 2), ("C", 8, 4), ("D", 6, 4)]:
            versions = {"base": config(2, 4), "left": config(4, 4, left_retries), "right": config(2, new_batch)}
            for state, values in versions.items():
                (root / state).write_text(json.dumps(values, indent=2) + "\n", encoding="utf-8")
            result = subprocess.run(["git", "merge-file", "-p", "left", "base", "right"],
                                    cwd=root, capture_output=True, text=True, check=True)
            versions["merged"] = json.loads(result.stdout)
            assert versions["merged"] == config(4, new_batch, left_retries)
            failures = {}
            for state, values in versions.items():
                occupancy = values["workers"] * values["batch_size"]
                failed = set()
                if occupancy > values["max_in_flight"]:
                    failed.add("capacity")
                if values["retries"] > 3:
                    failed.add("retry_limit")
                failures[state] = failed
                print(name, state, occupancy, "/", values["max_in_flight"], sorted(failed) or "PASS")
            parents = failures["left"] | failures["right"]
            assert failures["base"] == failures["right"] == set()
            assert failures["left"] == ({"retry_limit"} if name in ("C", "D") else set())
            assert failures["merged"] & parents == failures["left"]
            assert failures["merged"] - parents == ({"capacity"} if name in ("A", "C") else set())



if __name__ == "__main__":
    replay()
