"""Replay first-test selection using CPython v3.13.0 Lib/textwrap.py and Lib/test/test_textwrap.py."""
import hashlib
import json
import sys
import types
import unittest
from pathlib import Path

root = Path(sys.argv[1])
receipt = json.loads((Path(__file__).parent / "receipts/cpython-test-selection.json").read_text())
files = {}
for name, digest in receipt["sha256"].items():
    raw = (root / name).read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"Unexpected file contents: {name}")
    files[name] = raw.decode()

changes = {
    "A": ("expandtabs(self.tabsize)", "expandtabs()"),
    "B": ("if self.break_on_hyphens is True:", "if True:"),
    "C": ("if self.fix_sentence_endings:", "if False:"),
    "D": ("if self.drop_whitespace and cur_line and", "if False and cur_line and"),
    "E": ("if self.replace_whitespace:", "if False:"),
}
def coverage_inventory(tests, source):
    targets = {}
    for key, (before, _) in changes.items():
        assert source.count(before) == 1
        targets[source[:source.index(before)].count("\n") + 1] = key
    covered = {}

    def trace(frame, event, arg):
        if frame.f_code.co_filename != "textwrap.py":
            return None
        if event == "line" and frame.f_lineno in targets:
            visited.add(targets[frame.f_lineno])
        return trace

    for group in unittest.defaultTestLoader.loadTestsFromModule(tests):
        for test in group:
            visited = set()
            sys.settrace(trace)
            try:
                result = test.run()
            finally:
                sys.settrace(None)
            assert result.wasSuccessful() and not result.skipped
            covered[test.id().removeprefix("upstream.")] = "".join(sorted(visited))
    assert len(covered) == 66
    return covered

picks = receipt["picks"]
for label in ["original", *changes]:
    source = files["textwrap.py"]
    if label in changes:
        old, new = changes[label]
        assert source.count(old) == 1
        source = source.replace(old, new)
    module = types.ModuleType("textwrap")
    sys.modules["textwrap"] = module
    exec(compile(source, "textwrap.py", "exec"), module.__dict__)
    tests = types.ModuleType("upstream")
    exec(compile(files["test_textwrap.py"], "test_textwrap.py", "exec"), tests.__dict__)
    if label == 'original' and '--coverage' in sys.argv[2:]:
        print(json.dumps(coverage_inventory(tests, source)))
        break
    result = unittest.TestResult()
    unittest.defaultTestLoader.loadTestsFromModule(tests).run(result)
    assert result.testsRun == 66 and not result.skipped and not result.errors
    failures = sorted(test.id().removeprefix("upstream.") for test, _ in result.failures)
    if label == "original":
        assert not failures
    print(json.dumps(dict(change=label, detectedBy=failures, firstPickDetected=picks.get(label) in failures)))
