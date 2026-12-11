"""Replay the saved two-dashboard worker trial against its integer count oracle."""
import json
from pathlib import Path
import runpy


def main():
    root = Path(__file__).resolve().parent
    saved = json.loads((root / "receipts/dashboard-complement-review.json").read_bytes())
    check = runpy.run_path(str(root / "check-rounded-accuracy.py"))["summarize"]
    answers = json.loads(saved["run"]["answer"])
    results = []
    # K subtracts the displayed first tile from 100. M formats both raw counts.
    for (name, independent), answer, expected in zip(
            [("K", False), ("M", True)], answers, saved["expected"], strict=True):
        assert answer.keys() == {"id", "independent", "verdict"} and answer["id"] == name
        assert type(answer["independent"]) is bool
        possible = [k for k in range(1081) if 100*k//1080 == 60
                    and (not independent or 100*(1080-k)//1080 == 40)]
        low, high = min(possible), max(possible)
        required = (605*1080 + 999)//1000
        truth = "pass" if low >= required else "fail" if high < required else "unresolved"
        assert expected == {"id": name, "independent": independent, "verdict": truth}
        local = check([("A", "60", "1080")], "60.5", "truncate",
                      complements=[("A", "40")] if answer["independent"] else [])
        results.append({"id": name, "minCount": low, "maxCount": high, "required": required,
                        "provenanceCorrect": answer["independent"] == independent,
                        "workerVerdict": answer["verdict"], "checkedVerdict": local["verdict"],
                        "expectedVerdict": truth})
    accepted = all(r["provenanceCorrect"] and r["workerVerdict"] == r["expectedVerdict"] for r in results)
    assert saved["review"] == ("accepted" if accepted else "incorrect")
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
