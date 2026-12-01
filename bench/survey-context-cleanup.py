"""Survey CPython context managers and check Wave_write cleanup on Python 3.12."""
import ast
import hashlib
import io
from pathlib import Path, PurePosixPath
import sys
import tarfile
from tempfile import TemporaryDirectory
import wave


def survey(archive):
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != "795c34f44df45a0e9b9710c8c71c15c671871524cd412ca14def212e8ccb155d":
            raise ValueError("Expected the Python-3.12.0.tar.xz release archive")
    files = exits = 0
    with tarfile.open(archive, "r:xz") as source:
        for entry in source:
            path = PurePosixPath(entry.name)
            if (not entry.isfile() or path.parts[:2] != ("Python-3.12.0", "Lib")
                    or path.suffix != ".py" or {"test", "tests"}.intersection(path.parts)):
                continue
            files += 1
            tree = ast.parse(source.extractfile(entry).read())
            exits += sum(isinstance(method, ast.FunctionDef) and method.name == "__exit__"
                         for cls in ast.walk(tree) if isinstance(cls, ast.ClassDef) for method in cls.body)
    print(f"{files} files; {exits} directly defined synchronous exit methods")


def check(destination, fail):
    sentinel = ValueError("body")
    caught = None
    try:
        with wave.open(destination, "wb") as writer:
            underlying = writer._file
            writer.setparams((1, 1, 8000, 2, "NONE", "not compressed"))
            writer.writeframesraw(b"x")
            if fail:
                raise sentinel
    except ValueError as error:
        caught = error
    assert caught is (sentinel if fail else None)
    owned = isinstance(destination, str)
    assert underlying.closed == owned and writer._file is None
    if not owned:
        destination.seek(0)
    with wave.open(destination, "rb") as reader:
        assert reader.getnframes() == 1 and reader.readframes(2) == b"x"
    print("filename" if owned else "BytesIO", "raised" if fail else "normal", "verified")


if __name__ == "__main__":
    if sys.version_info[:2] != (3, 12):
        raise SystemExit("Run with Python 3.12")
    survey(Path(sys.argv[1]))
    with TemporaryDirectory() as temp:
        for fail in (False, True):
            check(str(Path(temp, "fixture.wav")), fail)
            with io.BytesIO() as stream:
                check(stream, fail)
