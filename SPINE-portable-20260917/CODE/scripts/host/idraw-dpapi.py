import ctypes
import sys


class _DataBlob(ctypes.Structure):
    _fields_ = [("cbData", ctypes.c_ulong), ("pbData", ctypes.c_void_p)]


def dpapi(protect: bool, data: bytes) -> bytes:
    if sys.platform != "win32":
        raise RuntimeError("DPAPI_UNSUPPORTED_PLATFORM")
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    func = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    func.argtypes = [
        ctypes.POINTER(_DataBlob),
        ctypes.c_wchar_p,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.POINTER(_DataBlob),
    ]
    func.restype = ctypes.c_int
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p

    buf = ctypes.create_string_buffer(data, len(data)) if data else ctypes.create_string_buffer(1)
    cin = _DataBlob(len(data), ctypes.cast(buf, ctypes.c_void_p) if data else None)
    cout = _DataBlob()
    if not func(ctypes.byref(cin), None, None, None, None, 0, ctypes.byref(cout)):
        raise OSError("DPAPI_PROTECT_FAILED" if protect else "DPAPI_UNPROTECT_FAILED")
    try:
        return ctypes.string_at(cout.pbData, cout.cbData)
    finally:
        kernel32.LocalFree(cout.pbData)


def main() -> None:
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode not in ("protect", "unprotect"):
        raise ValueError("DPAPI_MODE_INVALID")
    payload = sys.stdin.buffer.read(4 * 1024 * 1024 + 1)
    if len(payload) > 4 * 1024 * 1024:
        raise ValueError("DPAPI_PAYLOAD_TOO_LARGE")
    result = dpapi(mode == "protect", payload)
    sys.stdout.buffer.write(result)


try:
    main()
except Exception as error:
    sys.stderr.write(str(error)[:160])
    sys.exit(2)
