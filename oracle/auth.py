"""Signature-based authentication for the oracle.

Until now the oracle had none, and `/screen` accepted whatever `address` the
caller typed. That let anyone submit data in someone else's name, and because
an approved submission overwrites that address's ledger record, it let anyone
replace a contributor's carried-forward dataset and burn their standing.

Everything here is ECDSA over a canonical message. No API keys, no sessions:
every party in this system already holds an Ethereum key, and the thing being
proven is control of an address, which a signature proves directly.

The messages are domain-separated and bind to the specific request. A signature
authorising a screening in round 3 must not be replayable against round 4, nor
against a different dataset.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Optional

from eth_account import Account
from eth_account.messages import encode_defunct
from fastapi import HTTPException
from web3 import Web3

_CONTRACTS_DIR = Path(__file__).resolve().parents[1] / "contracts"
DEPLOYMENT = os.environ.get("ORACLE_DEPLOYMENT", "localhost")

# Set to "0" to run an unauthenticated oracle, which only makes sense for a
# local demo with no adversary. Any other value, including unset, enforces.
AUTH_ENABLED = os.environ.get("ORACLE_AUTH", "1") != "0"


def contributor_message(round_id: int, dataset_hash: str) -> str:
    """What a contributor signs to submit a dataset for screening."""
    return f"OriginX screening\nround: {round_id}\ndataset: {dataset_hash}"


def operator_message(action: str, round_id: int) -> str:
    """What the operator signs to take a privileged action on a round."""
    return f"OriginX operator\naction: {action}\nround: {round_id}"


def recover(message: str, signature: str) -> str:
    try:
        return Account.recover_message(encode_defunct(text=message), signature=signature)
    except Exception as e:  # malformed signatures surface as several exception types
        raise HTTPException(401, f"signature could not be recovered: {e}")


def require_address_ownership(address: str, message: str, signature: Optional[str]) -> str:
    """Proves the caller controls `address`, returning it checksummed."""
    try:
        expected = Web3.to_checksum_address(address)
    except ValueError:
        raise HTTPException(400, f"{address!r} is not a valid Ethereum address")

    if not AUTH_ENABLED:
        return expected
    if not signature:
        raise HTTPException(401, "a signature is required to act for an address")

    signer = recover(message, signature)
    if signer != expected:
        raise HTTPException(401, f"signature is from {signer}, not {expected}")
    return expected


def operator_address() -> str:
    path = _CONTRACTS_DIR / "deployments" / f"{DEPLOYMENT}.json"
    if not path.exists():
        raise HTTPException(503, f"no deployment at {path}; cannot establish who the operator is")
    return Web3.to_checksum_address(json.loads(path.read_text())["operator"])


def require_operator(action: str, round_id: int, signature: Optional[str]) -> None:
    """Gates an action to the operator named in the deployment."""
    if not AUTH_ENABLED:
        return
    if not signature:
        raise HTTPException(401, f"operator signature required for {action}")

    signer = recover(operator_message(action, round_id), signature)
    expected = operator_address()
    if signer != expected:
        raise HTTPException(403, f"{signer} is not the operator for this deployment")
