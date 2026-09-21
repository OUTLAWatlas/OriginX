"""Merkle tree over TMC-Shapley evaluation trace steps.

Leaf construction must match DisputeGame.bisectL1 exactly:
    keccak256(abi.encode(uint256 index, bytes32 tupleHash))
"""

from __future__ import annotations

from typing import List

from eth_abi import encode
from web3 import Web3

from .merkle_utils import merkle_proof, merkle_root


def tuple_hash(
    round_id: int,
    position: int,
    contributor_idx: int,
    score_with: float,
    score_without: float,
    marginal: float,
) -> bytes:
    """Canonical hash of one (round, position) evaluation step. Only the oracle
    and challenger need to agree on this off-chain; the contract only ever
    verifies it against the committed root, never recomputes it."""
    fp = lambda x: int(round(x * 1_000_000))  # noqa: E731  fixed-point, 6 decimals
    return Web3.keccak(
        encode(
            ["uint256", "uint256", "uint256", "int256", "int256", "int256"],
            [round_id, position, contributor_idx, fp(score_with), fp(score_without), fp(marginal)],
        )
    )


def step_leaf(index: int, step_tuple_hash: bytes) -> bytes:
    return Web3.keccak(encode(["uint256", "bytes32"], [index, step_tuple_hash]))


def build_eval_trace_tree(tuple_hashes: List[bytes]) -> bytes:
    return merkle_root([step_leaf(i, h) for i, h in enumerate(tuple_hashes)])


def eval_trace_proof(tuple_hashes: List[bytes], index: int) -> List[bytes]:
    return merkle_proof([step_leaf(i, h) for i, h in enumerate(tuple_hashes)], index)
