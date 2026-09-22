"""IPFS content-addressed storage for dataset + SHAP report pinning (doc
Section 5). Talks directly to a local Kubo daemon's HTTP API rather than the
`ipfshttpclient` package -- that package version-gates against the daemon's
reported API version and tends to refuse newer Kubo releases; a couple of
plain POSTs is simpler and it's all that package does under the hood anyway.

Requires a running daemon (`ipfs daemon`, default RPC at 127.0.0.1:5001).
"""

from __future__ import annotations

import json

import httpx

DEFAULT_API_URL = "http://127.0.0.1:5001"


class IPFSClient:
    def __init__(self, api_url: str = DEFAULT_API_URL, timeout: float = 10.0):
        self.api_url = api_url.rstrip("/")
        self.timeout = timeout

    def is_reachable(self) -> bool:
        try:
            resp = httpx.post(f"{self.api_url}/api/v0/version", timeout=2.0)
            return resp.status_code == 200
        except httpx.HTTPError:
            return False

    def add_bytes(self, data: bytes) -> str:
        resp = httpx.post(f"{self.api_url}/api/v0/add", files={"file": data}, timeout=self.timeout)
        resp.raise_for_status()
        return resp.json()["Hash"]

    def get_bytes(self, cid: str) -> bytes:
        resp = httpx.post(f"{self.api_url}/api/v0/cat", params={"arg": cid}, timeout=self.timeout)
        resp.raise_for_status()
        return resp.content

    def add_json(self, data: dict) -> str:
        return self.add_bytes(json.dumps(data, sort_keys=True).encode("utf-8"))

    def get_json(self, cid: str) -> dict:
        return json.loads(self.get_bytes(cid))

    def pin(self, cid: str) -> None:
        resp = httpx.post(f"{self.api_url}/api/v0/pin/add", params={"arg": cid}, timeout=self.timeout)
        resp.raise_for_status()
