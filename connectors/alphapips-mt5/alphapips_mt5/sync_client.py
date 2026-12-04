"""
Outbound HTTPS synchronization transport for AlphaPips MT5 Connector.
Never creates a public listener or sends trading commands.
"""

from __future__ import annotations

import json
import ssl
import urllib.error
import urllib.request
from typing import Any, Dict, Tuple

from . import SCHEMA_VERSION, __version__
from .security import build_signed_headers, compute_sha256_hex, redact_text, validate_backend_url


class BackendTransportError(RuntimeError):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


class AlphaPipsApiClient:
    def __init__(self, base_url: str, timeout_sec: float = 20.0) -> None:
        self.base_url = validate_backend_url(base_url)
        self.timeout_sec = timeout_sec
        self._ssl_ctx = ssl.create_default_context()

    def redeem_pairing_code(
        self,
        pairing_code: str,
        device_name: str,
        terminals: list[dict],
        machine_id: str | None = None,
        os_version: str | None = None,
    ) -> Dict[str, Any]:
        payload = {
            "action": "redeem",
            "pairingCode": pairing_code.strip(),
            "deviceName": device_name,
            "machineId": machine_id,
            "osVersion": os_version,
            "connectorVersion": __version__,
            "schemaVersion": SCHEMA_VERSION,
            "requestedScopes": ["mt5:read_only", "mt5:sync"],
            "terminals": terminals,
        }
        return self._post_unsigned("/api/mt5/pairing", payload)

    def send_heartbeat(
        self,
        device_id: str,
        device_token: str,
        signing_secret: str,
        payload: Dict[str, Any],
    ) -> Dict[str, Any]:
        return self._post_signed(
            "/api/mt5/heartbeat", device_id, device_token, signing_secret, payload
        )

    def send_ingest_batch(
        self,
        device_id: str,
        device_token: str,
        signing_secret: str,
        payload: Dict[str, Any],
    ) -> Dict[str, Any]:
        return self._post_signed(
            "/api/mt5/ingest", device_id, device_token, signing_secret, payload
        )

    def _post_unsigned(self, path: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        raw = json.dumps(payload, separators=(",", ":"))
        req = urllib.request.Request(
            url=f"{self.base_url}{path}",
            data=raw.encode("utf-8"),
            method="POST",
            headers={"Content-Type": "application/json"},
        )
        return self._execute(req)

    def _post_signed(
        self,
        path: str,
        device_id: str,
        device_token: str,
        signing_secret: str,
        payload: Dict[str, Any],
    ) -> Dict[str, Any]:
        payload_with_ver = dict(payload)
        payload_with_ver.setdefault("schemaVersion", SCHEMA_VERSION)
        raw = json.dumps(payload_with_ver, separators=(",", ":"))
        headers = build_signed_headers(
            device_id=device_id,
            device_token=device_token,
            signing_secret=signing_secret,
            raw_body=raw,
            request_id=payload.get("requestId"),
        )
        headers["X-AlphaPips-Payload-Sha256"] = compute_sha256_hex(raw)
        req = urllib.request.Request(
            url=f"{self.base_url}{path}",
            data=raw.encode("utf-8"),
            method="POST",
            headers=headers,
        )
        return self._execute(req)

    def _execute(self, req: urllib.request.Request) -> Dict[str, Any]:
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_sec, context=self._ssl_ctx) as resp:
                body = resp.read().decode("utf-8")
                return json.loads(body) if body else {}
        except urllib.error.HTTPError as exc:
            raw_err = exc.read().decode("utf-8", errors="replace")
            msg = redact_text(raw_err)
            try:
                parsed = json.loads(raw_err)
                msg = redact_text(str(parsed.get("error") or msg))
            except Exception:
                pass
            raise BackendTransportError(exc.code, msg) from exc
        except urllib.error.URLError as exc:
            raise BackendTransportError(0, f"Network unreachable: {redact_text(str(exc.reason))}") from exc
