"""
Security helpers for the AlphaPips MT5 read-only connector:
- Windows DPAPI secret sealing/unsealing for device credentials
- HMAC-SHA256 outbound request signing + replay headers
- HTTPS enforcement for remote URLs
- Log secret redaction
"""

from __future__ import annotations

import base64
import ctypes
import ctypes.wintypes
import hashlib
import hmac
import json
import logging
import os
import re
import sys
import time
import uuid
from pathlib import Path
from typing import Any, Dict, Optional
from urllib.parse import urlparse


SECRET_PATTERNS = [
    re.compile(r"apmt5_live_[a-fA-F0-9]+"),
    re.compile(r"(X-AlphaPips-Signature['\":\s=]+)[a-fA-F0-9]+", re.IGNORECASE),
    re.compile(r"(Bearer\s+)[A-Za-z0-9_\-\.]+", re.IGNORECASE),
]


class RedactingFilter(logging.Filter):
    """Redacts device tokens and signatures before emitting logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        for pat in SECRET_PATTERNS:
            msg = pat.sub("[REDACTED]", msg)
        record.msg = msg
        record.args = ()
        return True


def redact_text(value: str) -> str:
    out = value
    for pat in SECRET_PATTERNS:
        out = pat.sub("[REDACTED]", out)
    return out


def validate_backend_url(raw_url: str) -> str:
    """
    Enforces HTTPS for all non-loopback AlphaPips backend URLs.
    Allows HTTP strictly for explicit loopback hosts during local development/testing.
    """
    url = (raw_url or "").strip().rstrip("/")
    parsed = urlparse(url)
    if not parsed.scheme or not parsed.netloc:
        raise ValueError(f"Invalid AlphaPips backend URL: {raw_url!r}")
    host = (parsed.hostname or "").lower()
    is_loopback = host in ("127.0.0.1", "localhost", "::1")
    if parsed.scheme != "https":
        if parsed.scheme == "http" and is_loopback:
            return url
        raise ValueError(
            "HTTPS is required for non-local AlphaPips backend URLs. Never transmit device tokens over plaintext HTTP."
        )
    return url


def compute_sha256_hex(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def build_signed_headers(
    device_id: str,
    device_token: str,
    signing_secret: str,
    raw_body: str,
    timestamp_sec: Optional[int] = None,
    request_id: Optional[str] = None,
) -> Dict[str, str]:
    ts = str(timestamp_sec if timestamp_sec is not None else int(time.time()))
    req_id = request_id or f"req_{uuid.uuid4().hex[:16]}"
    body_hash = compute_sha256_hex(raw_body)
    sig_input = f"{ts}:{req_id}:{body_hash}".encode("utf-8")
    signature = hmac.new(signing_secret.encode("utf-8"), sig_input, hashlib.sha256).hexdigest()
    return {
        "Authorization": f"Bearer {device_token}",
        "Content-Type": "application/json",
        "X-AlphaPips-Device-Id": device_id,
        "X-AlphaPips-Timestamp": ts,
        "X-AlphaPips-Request-Id": req_id,
        "X-AlphaPips-Signature": signature,
        "X-AlphaPips-Payload-Sha256": body_hash,
    }


# ---------------------------------------------------------------------------
# Windows DPAPI Credential Protection (CryptProtectData / CryptUnprotectData)
# ---------------------------------------------------------------------------

class _DATA_BLOB(ctypes.Structure):
    _fields_ = [
        ("cbData", ctypes.wintypes.DWORD),
        ("pbData", ctypes.POINTER(ctypes.c_char)),
    ]


def _dpapi_protect(plaintext: bytes) -> bytes:
    if sys.platform != "win32":
        raise RuntimeError("Windows DPAPI is only available on win32.")
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    buf = ctypes.create_string_buffer(plaintext, len(plaintext))
    in_blob = _DATA_BLOB(len(plaintext), buf)
    out_blob = _DATA_BLOB()
    # CRYPTPROTECT_UI_FORBIDDEN = 0x1
    if not crypt32.CryptProtectData(
        ctypes.byref(in_blob),
        "AlphaPipsMT5Credential",
        None,
        None,
        None,
        0x1,
        ctypes.byref(out_blob),
    ):
        raise ctypes.WinError()
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


def _dpapi_unprotect(ciphertext: bytes) -> bytes:
    if sys.platform != "win32":
        raise RuntimeError("Windows DPAPI is only available on win32.")
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    buf = ctypes.create_string_buffer(ciphertext, len(ciphertext))
    in_blob = _DATA_BLOB(len(ciphertext), buf)
    out_blob = _DATA_BLOB()
    if not crypt32.CryptUnprotectData(
        ctypes.byref(in_blob),
        None,
        None,
        None,
        None,
        0x1,
        ctypes.byref(out_blob),
    ):
        raise ctypes.WinError()
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


class CredentialVault:
    """
    Stores connector device credentials securely:
    - On Windows: encrypted with user-scoped Windows DPAPI (no plaintext tokens on disk)
    - On non-Windows CI/testing: base64-obfuscated owner-only 0600 temp file or memory fallback
    """

    def __init__(self, vault_path: Path):
        self.vault_path = vault_path

    def save(self, data: Dict[str, Any]) -> None:
        self.vault_path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(data, separators=(",", ":")).encode("utf-8")
        if sys.platform == "win32":
            blob = _dpapi_protect(payload)
            wrapper = {
                "protection": "windows_dpapi_current_user",
                "ciphertext_b64": base64.b64encode(blob).decode("ascii"),
            }
        else:
            wrapper = {
                "protection": "non_win32_test_fallback",
                "payload_b64": base64.b64encode(payload).decode("ascii"),
            }
        self.vault_path.write_text(json.dumps(wrapper, indent=2), encoding="utf-8")
        try:
            os.chmod(self.vault_path, 0o600)
        except OSError:
            pass

    def load(self) -> Optional[Dict[str, Any]]:
        if not self.vault_path.exists():
            return None
        wrapper = json.loads(self.vault_path.read_text(encoding="utf-8"))
        prot = wrapper.get("protection")
        if prot == "windows_dpapi_current_user":
            blob = base64.b64decode(wrapper["ciphertext_b64"])
            raw = _dpapi_unprotect(blob)
            return json.loads(raw.decode("utf-8"))
        if prot == "non_win32_test_fallback":
            raw = base64.b64decode(wrapper["payload_b64"])
            return json.loads(raw.decode("utf-8"))
        raise ValueError(f"Unsupported credential vault format: {prot!r}")

    def clear(self) -> None:
        if self.vault_path.exists():
            self.vault_path.unlink()
