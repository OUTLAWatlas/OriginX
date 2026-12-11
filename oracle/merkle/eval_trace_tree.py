"""Merkle tree over TMC-Shapley evaluation trace steps.

Must match DisputeGame exactly:
    tupleHash = keccak256(abi.encode(Step))
    leaf      = keccak256(abi.encode(uint256 index, bytes32 tupleHash))
with ordered (not sorted) pair hashing, so each step index has exactly one slot.
"""

from __future__ import annotations

from typing import List

from eth_abi import encode
from web3 import Web3

from .merkle_utils import merkle_proof, merkle_root, ordered_pair


def tuple_hash(
    permutation: int,
    position: int,
    contributor_idx: int,
    score: int,
    model_root: bytes,
    n_trees: int,
    predictions_hash: bytes,
) -> bytes:
    """Hash of one evaluation step, in DisputeGame.Step field order. The chain
    recomputes this when the oracle reveals the step."""
    return Web3.keccak(
        encode(
            ["uint256", "uint256", "uint256", "uint256", "bytes32", "uint256", "bytes32"],
            [permutation, position, contributor_idx, score, model_root, n_trees, predictions_hash],
        )
    )


def step_leaf(index: int, step_tuple_hash: bytes) -> bytes:
    return Web3.keccak(encode(["uint256", "bytes32"], [index, step_tuple_hash]))


def build_eval_trace_tree(tuple_hashes: List[bytes]) -> bytes:
    return merkle_root([step_leaf(i, h) for i, h in enumerate(tuple_hashes)], ordered_pair)


def eval_trace_proof(tuple_hashes: List[bytes], index: int) -> List[bytes]:
    return merkle_proof([step_leaf(i, h) for i, h in enumerate(tuple_hashes)], index, ordered_pair)
