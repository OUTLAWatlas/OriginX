"""M8 checks. Needs a local Kubo daemon (`ipfs daemon`, default RPC at
127.0.0.1:5001) -- skips cleanly if one isn't running rather than mocking an
IPFS backend, since a mock would only prove the mock works.
"""

import pytest

from ipfs.client import IPFSClient
from ipfs.dataset import canonical_dataset_bytes, dataset_hash

_client = IPFSClient()
pytestmark = pytest.mark.skipif(not _client.is_reachable(), reason="no local IPFS daemon at 127.0.0.1:5001")


def test_round_trips_bytes():
    cid = _client.add_bytes(b"hello ipfs")
    assert _client.get_bytes(cid) == b"hello ipfs"


def test_round_trips_json():
    cid = _client.add_json({"a": 1, "b": [1, 2, 3]})
    assert _client.get_json(cid) == {"a": 1, "b": [1, 2, 3]}


def test_dataset_hash_matches_refetched_content():
    raw = canonical_dataset_bytes([[1.0, 2.0], [3.0, 4.0]], [1, 0])
    cid = _client.add_bytes(raw)
    fetched = _client.get_bytes(cid)
    assert fetched == raw
    assert dataset_hash(fetched) == dataset_hash(raw)
