"""Build clean three-way merges and check the same capacity contract in all four states."""
import json
from pathlib import Path
import subprocess
import tempfile


def config(workers, batch):
    return {"workers": workers, "queue": "reports", "ordered": True,
            "retries": 2, "batch_size": batch, "max_in_flight": 24}


def replay():
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        for name, new_batch, expected in [("A", 8, False), ("B", 6, True)]:
            versions = {"base": config(2, 4), "left": config(4, 4), "right": config(2, new_batch)}
            for state, values in versions.items():
                (root / state).write_text(json.dumps(values, indent=2) + "\n", encoding="utf-8")
            result = subprocess.run(["git", "merge-file", "-p", "left", "base", "right"],
                                    cwd=root, capture_output=True, text=True, check=True)
            versions["merged"] = json.loads(result.stdout)
            assert versions["merged"] == config(4, new_batch)
            for state, values in versions.items():
                occupancy = values["workers"] * values["batch_size"]
                passed = occupancy <= values["max_in_flight"]
                assert passed == (state != "merged" or expected)
                print(name, state, occupancy, "/", values["max_in_flight"], "PASS" if passed else "FAIL")


if __name__ == "__main__":
    replay()
