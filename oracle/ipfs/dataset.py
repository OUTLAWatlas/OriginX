"""Canonical dataset serialization: the same bytes get pinned to IPFS and
hashed for the on-chain commitment, so anyone can refetch a dataset by CID
and confirm keccak256(bytes) == the datasetHash a contributor registered.
"""

from __future__ import annotations

import json

import numpy as np
from web3 import Web3


def canonical_dataset_bytes(X, y) -> bytes:
    payload = {"X": np.asarray(X).tolist(), "y": np.asarray(y).tolist()}
    return json.dumps(payload, sort_keys=True).encode("utf-8")


def dataset_hash(canonical_bytes: bytes) -> bytes:
    return Web3.keccak(canonical_bytes)
