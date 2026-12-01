"""Exercise CPython 3.12.0 callback selection on a missing synthetic path."""
import hashlib
from pathlib import Path
import sys
import tarfile
import tempfile
import types
import warnings


def replay(archive):
    if sys.version_info[:2] != (3, 12):
        raise SystemExit("Run with Python 3.12")
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != "795c34f44df45a0e9b9710c8c71c15c671871524cd412ca14def212e8ccb155d":
            raise ValueError("Expected the unmodified Python-3.12.0.tar.xz")
    with tarfile.open(archive, "r:xz") as bundle:
        name = "Python-3.12.0/Lib/shutil.py"
        source = bundle.extractfile(name).read()
    module = types.ModuleType("fixture_shutil")
    exec(compile(source, name, "exec"), module.__dict__)
    with tempfile.TemporaryDirectory() as temp:
        missing = Path(temp, "never-created")
        for old in (False, True):
            for new in (False, True):
                for ignore in (False, True):
                    seen = []
                    def legacy(func, path, info):
                        assert isinstance(info[1], FileNotFoundError)
                        seen.append("legacy tuple")

                    def modern(func, path, exc):
                        assert isinstance(exc, FileNotFoundError)
                        seen.append("modern exception")

                    with warnings.catch_warnings(record=True) as caught:
                        warnings.simplefilter("always")
                        try:
                            module.rmtree(missing, ignore_errors=ignore,
                                          onerror=legacy if old else None, onexc=modern if new else None)
                        except FileNotFoundError:
                            seen.append("raised")
                    assert [w.category for w in caught] == ([DeprecationWarning] if old else [])
                    expected = [] if ignore else ["modern exception" if new else "legacy tuple" if old else "raised"]
                    assert set(seen) == set(expected), (expected, seen)
                    print(old, new, ignore, len(caught), seen)


if __name__ == "__main__":
    replay(Path(sys.argv[1]))
