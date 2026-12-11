from unittest.mock import Mock, patch

import pytest

from ipfs.client import IPFSClient


def test_pinata_authentication_uses_token():
    response = Mock(status_code=200)
    with patch("ipfs.client.httpx.get", return_value=response) as get:
        client = IPFSClient(provider="pinata", api_token="test-token")

        assert client.is_reachable()

    get.assert_called_once_with(
        "https://api.pinata.cloud/data/testAuthentication",
        headers={"Authorization": "Bearer test-token"},
        timeout=2.0,
    )


def test_pinata_upload_returns_ipfs_hash():
    response = Mock()
    response.json.return_value = {"IpfsHash": "bafy-demo"}
    with patch("ipfs.client.httpx.post", return_value=response) as post:
        client = IPFSClient(provider="pinata", api_token="test-token")

        cid = client.add_bytes(b"encrypted synthetic data")

    assert cid == "bafy-demo"
    response.raise_for_status.assert_called_once_with()
    post.assert_called_once()
    assert post.call_args.kwargs["headers"] == {"Authorization": "Bearer test-token"}
    assert post.call_args.kwargs["files"]["file"][1] == b"encrypted synthetic data"


def test_pinata_upload_requires_a_token():
    client = IPFSClient(provider="pinata", api_token="")

    with pytest.raises(RuntimeError, match="ORACLE_IPFS_API_TOKEN"):
        client.add_bytes(b"data")
