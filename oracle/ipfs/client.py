"""IPFS storage for encrypted dataset and SHAP report content.

The local Kubo provider is the development default. Hosted deployments can use
Pinata's authenticated pinning API and its public IPFS gateway.
"""

from __future__ import annotations

import json
import os

import httpx

DEFAULT_API_URL = "http://127.0.0.1:5001"
DEFAULT_PINATA_API_URL = "https://api.pinata.cloud"
DEFAULT_PINATA_GATEWAY_URL = "https://gateway.pinata.cloud"


class IPFSClient:
    def __init__(
        self,
        api_url: str | None = None,
        timeout: float = 10.0,
        provider: str | None = None,
        api_token: str | None = None,
        gateway_url: str | None = None,
    ):
        self.provider = (provider or os.environ.get("ORACLE_IPFS_PROVIDER", "kubo")).lower()
        if self.provider not in {"kubo", "pinata"}:
            raise ValueError(f"unsupported IPFS provider: {self.provider}")
        default_api_url = DEFAULT_PINATA_API_URL if self.provider == "pinata" else DEFAULT_API_URL
        self.api_url = (api_url or os.environ.get("ORACLE_IPFS_API_URL") or default_api_url).rstrip("/")
        self.api_token = api_token or os.environ.get("ORACLE_IPFS_API_TOKEN")
        self.gateway_url = (
            gateway_url or os.environ.get("ORACLE_IPFS_GATEWAY_URL") or DEFAULT_PINATA_GATEWAY_URL
        ).rstrip("/")
        self.timeout = timeout

    def _pinata_headers(self) -> dict[str, str]:
        if not self.api_token:
            raise RuntimeError("ORACLE_IPFS_API_TOKEN is required for the Pinata provider")
        return {"Authorization": f"Bearer {self.api_token}"}

    def is_reachable(self) -> bool:
        try:
            if self.provider == "pinata":
                if not self.api_token:
                    return False
                resp = httpx.get(
                    f"{self.api_url}/data/testAuthentication",
                    headers=self._pinata_headers(),
                    timeout=2.0,
                )
                return resp.status_code == 200
            resp = httpx.post(f"{self.api_url}/api/v0/version", timeout=2.0)
            return resp.status_code == 200
        except httpx.HTTPError:
            return False

    def add_bytes(self, data: bytes) -> str:
        if self.provider == "pinata":
            resp = httpx.post(
                f"{self.api_url}/pinning/pinFileToIPFS",
                headers=self._pinata_headers(),
                files={"file": ("originx-dataset.bin", data, "application/octet-stream")},
                timeout=self.timeout,
            )
            resp.raise_for_status()
            return resp.json()["IpfsHash"]
        resp = httpx.post(f"{self.api_url}/api/v0/add", files={"file": data}, timeout=self.timeout)
        resp.raise_for_status()
        return resp.json()["Hash"]

    def get_bytes(self, cid: str) -> bytes:
        if self.provider == "pinata":
            resp = httpx.get(f"{self.gateway_url}/ipfs/{cid}", timeout=self.timeout)
            resp.raise_for_status()
            return resp.content
        resp = httpx.post(f"{self.api_url}/api/v0/cat", params={"arg": cid}, timeout=self.timeout)
        resp.raise_for_status()
        return resp.content

    def add_json(self, data: dict) -> str:
        return self.add_bytes(json.dumps(data, sort_keys=True).encode("utf-8"))

    def get_json(self, cid: str) -> dict:
        return json.loads(self.get_bytes(cid))

    def pin(self, cid: str) -> None:
        if self.provider == "pinata":
            resp = httpx.post(
                f"{self.api_url}/pinning/pinByHash",
                headers=self._pinata_headers(),
                json={"hashToPin": cid},
                timeout=self.timeout,
            )
            resp.raise_for_status()
            return
        resp = httpx.post(f"{self.api_url}/api/v0/pin/add", params={"arg": cid}, timeout=self.timeout)
        resp.raise_for_status()
