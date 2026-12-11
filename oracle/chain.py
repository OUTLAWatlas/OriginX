"""Read-only chain access for the oracle.

The oracle must check dispute outcomes itself rather than trust a caller's
word for them: a client-supplied "no disputes outstanding" flag is exactly
the hole that /screen used to have with client-supplied validation sets.

Read-only on purpose. Posting shares and funding the marketplace are operator
actions signed by the operator's own key, not something this service does.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import List, Optional

from web3 import Web3

RPC_URL = os.environ.get("ORACLE_RPC_URL", "http://127.0.0.1:8545")
DEPLOYMENT = os.environ.get("ORACLE_DEPLOYMENT", "localhost")

_CONTRACTS_DIR = Path(__file__).resolve().parents[1] / "contracts"

# Dispute.state values, mirroring DisputeGame.GameState.
RESOLVED_CHALLENGER_WINS = 7
RESOLVED_ORACLE_WINS = 8

# DisputeKind
PROVIDER = 0
BUYER = 1


class ChainUnavailable(RuntimeError):
    """Raised when the chain can't be reached or isn't deployed."""


def _artifact_abi(name: str) -> list:
    path = _CONTRACTS_DIR / "artifacts" / "contracts" / f"{name}.sol" / f"{name}.json"
    if not path.exists():
        raise ChainUnavailable(f"missing artifact {path}; run `npx hardhat compile` in contracts/")
    return json.loads(path.read_text())["abi"]


def _addresses() -> dict:
    path = _CONTRACTS_DIR / "deployments" / f"{DEPLOYMENT}.json"
    if not path.exists():
        raise ChainUnavailable(f"missing deployment {path}; run scripts/deploy.js first")
    return json.loads(path.read_text())


def connect() -> Web3:
    w3 = Web3(Web3.HTTPProvider(RPC_URL))
    if not w3.is_connected():
        raise ChainUnavailable(f"no chain reachable at {RPC_URL}")
    return w3


def _contract(name: str, w3: Optional[Web3] = None):
    w3 = w3 or connect()
    addrs = _addresses()
    if name not in addrs:
        raise ChainUnavailable(f"{name} is not in the deployment file")
    return w3.eth.contract(address=Web3.to_checksum_address(addrs[name]), abi=_artifact_abi(name))


def dispute_game(w3: Optional[Web3] = None):
    return _contract("DisputeGame", w3)


def round_exists(round_id: int) -> bool:
    return _contract("ContributorRegistry").functions.roundExists(round_id).call()


def round_seed(round_id: int) -> Optional[str]:
    """The seed revealed on-chain for this round, or None if not revealed yet."""
    seed = _contract("ContributorRegistry").functions.seed(round_id).call()
    return "0x" + seed.hex() if any(seed) else None


def is_registered(round_id: int, address: str, dataset_hash: bytes) -> bool:
    """Whether `address` staked on exactly this dataset in this round.

    A withdrawn stake still counts: the registration record is permanent.
    """
    info = _contract("ContributorRegistry").functions.contributors(round_id, address).call()
    # Field order mirrors ContributorRegistry.ContributorInfo.
    committed_hash, registered_at = info[0], info[3]
    return registered_at > 0 and committed_hash == dataset_hash


def round_contributors(round_id: int) -> List[str]:
    """The round's admitted contributors, in the order the chain holds them.

    That order is not cosmetic: ModelMarketplace pairs the i-th committed
    marginal total with the i-th address in this list, and DisputeGame derives
    each trace step's contributor from an index into it. Valuing them in any
    other order would pay the wrong people.
    """
    registry = _contract("ContributorRegistry")
    count = registry.functions.contributorCount(round_id).call()
    return [registry.functions.contributorList(round_id, i).call() for i in range(count)]


def is_admitted(round_id: int, address: str, dataset_hash: bytes) -> bool:
    """Whether `address` staked on exactly this dataset and cleared the on-chain
    quality gate for this round. A withdrawn stake still counts: the
    registration record is permanent."""
    info = _contract("ContributorRegistry").functions.contributors(round_id, address).call()
    # Field order mirrors ContributorRegistry.ContributorInfo.
    committed_hash, registered_at, admission_root = info[0], info[3], info[5]
    return registered_at > 0 and committed_hash == dataset_hash and admission_root != b"\x00" * 32


def won_disputes_against(eval_trace_root: bytes, kind: Optional[int] = None) -> List[int]:
    """Dispute ids that a challenger WON against this round's evaluation trace.

    The eval-trace Merkle root is what ties a dispute to a round: initiateDispute
    commits to it, and it uniquely identifies one round's computation.

    A won dispute means the oracle's traversal was contradicted on-chain, so the
    posted result for that round is proven wrong. It does not say what the right
    answer is -- only that this one is not it.
    """
    game = dispute_game()
    count = game.functions.disputeCount().call()

    # Read fields by name: positional indices silently went stale when the
    # struct gained a field, and this check stopped matching anything.
    getter = next(f for f in game.abi if f.get("name") == "disputes")
    names = [o["name"] for o in getter["outputs"]]

    won = []
    for dispute_id in range(1, count + 1):
        d = dict(zip(names, game.functions.disputes(dispute_id).call()))
        root, state, dispute_kind = d["evalTraceMerkleRoot"], d["state"], d["kind"]
        if root != eval_trace_root:
            continue
        if state != RESOLVED_CHALLENGER_WINS:
            continue
        if kind is not None and dispute_kind != kind:
            continue
        won.append(dispute_id)
    return won
