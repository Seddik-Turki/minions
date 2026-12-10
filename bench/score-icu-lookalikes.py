"""Replay the catalog-ID pilot using Windows system ICU (Python standard library)."""
import ctypes as c
import json
from pathlib import Path
import unicodedata

trial = json.loads((Path(__file__).parent / "receipts" / "icu-lookalikes.json").read_text("utf-8"))
icu = c.CDLL("icu.dll")
status = c.c_int32(0)
icu.uspoof_open.argtypes = [c.POINTER(c.c_int32)]
icu.uspoof_open.restype = c.c_void_p
icu.uspoof_close.argtypes = [c.c_void_p]
icu.uspoof_close.restype = None
icu.uspoof_getSkeletonUTF8.argtypes = [
    c.c_void_p, c.c_uint32, c.c_char_p, c.c_int32,
    c.c_char_p, c.c_int32, c.POINTER(c.c_int32)
]
icu.uspoof_getSkeletonUTF8.restype = c.c_int32
version = (c.c_uint8 * 4)()
icu.u_getVersion(version)
checker = icu.uspoof_open(c.byref(status))
if not checker or status.value > 0:
    raise RuntimeError(f"ICU initialization failed: {status.value}")


def skeleton(value):
    data = value.encode("utf-8")
    buf = c.create_string_buffer(256)
    error = c.c_int32(0)
    size = icu.uspoof_getSkeletonUTF8(checker, 0, data, len(data), buf, len(buf), c.byref(error))
    if error.value > 0 or size > len(buf):
        raise RuntimeError(f"ICU skeleton failed: {error.value}, required length {size}")
    return buf.raw[:size]


try:
    truth = [key for key, a, b in trial["pairs"] if skeleton(a) == skeleton(b)]
finally:
    icu.uspoof_close(checker)
nfc = [key for key, a, b in trial["pairs"]
       if unicodedata.normalize("NFC", a) == unicodedata.normalize("NFC", b)]
answer = trial["answer"].strip().removeprefix("```json\n").removesuffix("\n```")
worker = json.loads(answer)
assert isinstance(worker, list) and len(worker) == len(set(worker))
assert set(worker) <= {key for key, _, _ in trial["pairs"]}
print("ICU", ".".join(map(str, version)), "matching pairs:", truth)
print("NFC matching pairs:", nfc)
print("Worker:", worker, "missed:", sorted(set(truth) - set(worker)),
      "extra:", sorted(set(worker) - set(truth)))
