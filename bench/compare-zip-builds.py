"""Build five in-memory ZIPs and compare their contents with a fixed baseline."""
from hashlib import sha256
from io import BytesIO
from zipfile import ZipFile, ZipInfo


def build(*, reverse=False, second=0, executable=False, edited=False):
    out = BytesIO()
    indices = range(1024)
    with ZipFile(out, "w") as archive:
        for i in reversed(indices) if reverse else indices:
            entry = ZipInfo(f"data/{i:04}.txt", (2020, 1, 1, 0, 0, second))
            entry.create_system = 3
            entry.external_attr = (0o100755 if executable and i == 0 else 0o100644) << 16
            payload = f"record {i}\n"
            if edited and i == 0:
                payload = "record X\n"
            archive.writestr(entry, payload)
    return out.getvalue()


def inventory(blob):
    with ZipFile(BytesIO(blob)) as archive:
        return {e.filename: (sha256(archive.read(e)).digest(), e.date_time, e.external_attr)
                for e in archive.infolist()}


if __name__ == "__main__":
    base = build()
    original = inventory(base)
    print("variant | archive SHA256 | reordered | changed payloads | changed times | changed modes")
    for name, options in [("baseline", {}), ("B", {"reverse": True}), ("C", {"second": 2}),
                          ("D", {"executable": True}), ("E", {"edited": True})]:
        blob = build(**options)
        entries = inventory(blob)
        assert len(entries) == 1024 and entries.keys() == original.keys()
        differences = [sum(entries[k][i] != original[k][i] for k in entries) for i in range(3)]
        print(name, sha256(blob).hexdigest(), list(entries) != list(original), *differences, sep=" | ")
